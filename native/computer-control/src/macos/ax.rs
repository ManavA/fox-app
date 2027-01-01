//! Accessibility calls, each returning plain Rust values.
use crate::model::{Fail, Point, Rect, Result, fail};
use objc2_application_services::{
    AXCopyMultipleAttributeOptions, AXError, AXUIElement, AXValue, AXValueType,
};
use objc2_core_foundation::{
    CFArray, CFBoolean, CFNumber, CFRange, CFRetained, CFString, CFType, CGPoint, CGSize, Type,
};
use std::ffi::{CStr, c_void};
use std::ptr::{self, NonNull};

/// Equal when the system says two references name the same element.
#[derive(Clone, PartialEq, Eq, Hash)]
pub struct Ax(pub CFRetained<AXUIElement>);

pub enum Attribute {
    Text(String),
    Flag(bool),
    Number(f64),
    Element(Ax),
    Elements(Vec<Ax>),
    Point(CGPoint),
    Size(CGSize),
}

fn convert(value: &CFType) -> Option<Attribute> {
    if let Some(text) = value.downcast_ref::<CFString>() {
        return Some(Attribute::Text(text.to_string()));
    }
    if let Some(flag) = value.downcast_ref::<CFBoolean>() {
        return Some(Attribute::Flag(flag.as_bool()));
    }
    if let Some(number) = value.downcast_ref::<CFNumber>() {
        return number.as_f64().map(Attribute::Number);
    }
    if let Some(element) = value.downcast_ref::<AXUIElement>() {
        return Some(Attribute::Element(Ax(element.retain())));
    }
    if let Some(array) = value.downcast_ref::<CFArray>() {
        // SAFETY: CoreFoundation arrays from the accessibility API hold CF objects.
        let array = unsafe { array.cast_unchecked::<CFType>() };
        let elements = array
            .iter()
            .filter_map(|item| {
                item.downcast_ref::<AXUIElement>()
                    .map(|element| Ax(element.retain()))
            })
            .collect();
        return Some(Attribute::Elements(elements));
    }
    let boxed = value.downcast_ref::<AXValue>()?;
    // SAFETY: the pointee matches the type tag checked just before.
    unsafe {
        match boxed.r#type() {
            AXValueType::CGPoint => {
                let mut point = CGPoint::default();
                boxed
                    .value(AXValueType::CGPoint, NonNull::from(&mut point).cast())
                    .then_some(Attribute::Point(point))
            }
            AXValueType::CGSize => {
                let mut size = CGSize::default();
                boxed
                    .value(AXValueType::CGSize, NonNull::from(&mut size).cast())
                    .then_some(Attribute::Size(size))
            }
            _ => None,
        }
    }
}

pub fn failure(error: AXError, what: &str) -> Fail {
    match error {
        AXError::InvalidUIElement => fail("stale", "The element is gone."),
        AXError::CannotComplete => fail("failed", format!("The app did not answer: {what}.")),
        AXError::ActionUnsupported
        | AXError::AttributeUnsupported
        | AXError::NotImplemented
        | AXError::NoValue => fail(
            "unsupported",
            format!("The element does not support: {what}."),
        ),
        AXError::APIDisabled => {
            let all = super::trusted_for_all();
            crate::model::missing(
                crate::model::Permission::Accessibility,
                if !all && super::trusted() {
                    super::trust::ONLY_SOME
                } else {
                    "macOS does not let Fox control this app. The user can allow it in Fox's Settings, Computer control."
                },
            )
        }
        error => fail("failed", format!("{what} failed ({}).", error.0)),
    }
}

#[test]
fn a_refused_app_names_the_permission() {
    let refused = failure(AXError::APIDisabled, "press");
    assert_ne!(refused.code, failure(AXError::Failure, "press").code);
}

fn check(error: AXError, what: &str) -> Result<()> {
    if error == AXError::Success {
        Ok(())
    } else {
        Err(failure(error, what))
    }
}

/// Seconds. A healthy app answers within milliseconds.
const ANSWER_LIMIT: f32 = 1.0;
/// The same while every app is asked for its windows.
pub const LIST_LIMIT: f32 = 0.25;

impl Ax {
    pub fn app(pid: i32) -> Self {
        // SAFETY: any pid is accepted; calls on a dead one return an error.
        let app = Self(unsafe { AXUIElement::new_application(pid) });
        app.set_timeout(ANSWER_LIMIT);
        app
    }

    /// A limit set on an app holds for that element only. This one holds for windows and controls,
    /// which otherwise wait six seconds each.
    pub fn limit_all() {
        Self::system().set_timeout(ANSWER_LIMIT);
    }

    pub fn system() -> Self {
        // SAFETY: takes no arguments.
        Self(unsafe { AXUIElement::new_system_wide() })
    }

    pub fn set_timeout(&self, seconds: f32) {
        // SAFETY: `self` is a live element reference.
        unsafe { self.0.set_messaging_timeout(seconds) };
    }

    pub fn pid(&self) -> Option<i32> {
        let mut pid = 0;
        // SAFETY: `pid` outlives the call.
        let error = unsafe { self.0.pid(NonNull::from(&mut pid)) };
        (error == AXError::Success).then_some(pid)
    }

    pub fn get(&self, name: &str) -> Option<Attribute> {
        let mut value: *const CFType = ptr::null();
        // SAFETY: on success `value` holds a reference we own.
        let value = unsafe {
            let error = self
                .0
                .copy_attribute_value(&CFString::from_str(name), NonNull::from(&mut value));
            if error != AXError::Success {
                return None;
            }
            CFRetained::from_raw(NonNull::new(value.cast_mut())?)
        };
        convert(&value)
    }

    /// Reads many attributes in one message. A missing one is `None`.
    pub fn many(&self, names: &CFArray) -> Result<Vec<Option<Attribute>>> {
        let mut values: *const CFArray = ptr::null();
        // SAFETY: on success `values` holds an array we own, one entry per name.
        let values = unsafe {
            let error = self.0.copy_multiple_attribute_values(
                names,
                AXCopyMultipleAttributeOptions(0),
                NonNull::from(&mut values),
            );
            check(error, "read the element")?;
            let values = NonNull::new(values.cast_mut())
                .ok_or_else(|| fail("failed", "The app returned no attributes."))?;
            CFRetained::from_raw(values)
        };
        // SAFETY: the array holds CF objects.
        let values = unsafe { values.cast_unchecked::<CFType>() };
        Ok(values.iter().map(|value| convert(&value)).collect())
    }

    pub fn text(&self, name: &str) -> Option<String> {
        match self.get(name)? {
            Attribute::Text(text) => Some(text),
            _ => None,
        }
    }

    pub fn flag(&self, name: &str) -> bool {
        matches!(self.get(name), Some(Attribute::Flag(true)))
    }

    pub fn element(&self, name: &str) -> Option<Ax> {
        match self.get(name)? {
            Attribute::Element(element) => Some(element),
            _ => None,
        }
    }

    /// None when the app did not answer in time, or is gone.
    pub fn answers(&self, name: &str) -> Option<Vec<Ax>> {
        let mut value: *const CFType = ptr::null();
        // SAFETY: on success `value` holds a reference we own.
        let value = unsafe {
            let error = self
                .0
                .copy_attribute_value(&CFString::from_str(name), NonNull::from(&mut value));
            if error == AXError::CannotComplete {
                return None;
            }
            if error != AXError::Success {
                return Some(Vec::new());
            }
            CFRetained::from_raw(NonNull::new(value.cast_mut())?)
        };
        match convert(&value) {
            Some(Attribute::Elements(elements)) => Some(elements),
            _ => Some(Vec::new()),
        }
    }

    pub fn elements(&self, name: &str) -> Vec<Ax> {
        match self.get(name) {
            Some(Attribute::Elements(elements)) => elements,
            _ => Vec::new(),
        }
    }

    pub fn rect(&self) -> Option<Rect> {
        match (self.get("AXPosition")?, self.get("AXSize")?) {
            (Attribute::Point(point), Attribute::Size(size)) => Some(rect(point, size)),
            _ => None,
        }
    }

    pub fn actions(&self) -> Vec<String> {
        let mut names: *const CFArray = ptr::null();
        // SAFETY: on success `names` holds an array of strings we own.
        unsafe {
            if self.0.copy_action_names(NonNull::from(&mut names)) != AXError::Success {
                return Vec::new();
            }
            let Some(names) = NonNull::new(names.cast_mut()) else {
                return Vec::new();
            };
            let names = CFRetained::from_raw(names);
            names
                .cast_unchecked::<CFString>()
                .iter()
                .map(|name| name.to_string())
                .collect()
        }
    }

    pub fn settable(&self, name: &str) -> bool {
        let mut settable = 0;
        // SAFETY: `settable` outlives the call.
        let error = unsafe {
            self.0
                .is_attribute_settable(&CFString::from_str(name), NonNull::from(&mut settable))
        };
        error == AXError::Success && settable != 0
    }

    pub fn perform(&self, action: &str) -> std::result::Result<(), AXError> {
        // SAFETY: `self` is a live element reference.
        match unsafe { self.0.perform_action(&CFString::from_str(action)) } {
            AXError::Success => Ok(()),
            error => Err(error),
        }
    }

    pub fn set(&self, name: &str, value: &CFType) -> std::result::Result<(), AXError> {
        // SAFETY: the app checks the value's type itself.
        match unsafe { self.0.set_attribute_value(&CFString::from_str(name), value) } {
            AXError::Success => Ok(()),
            error => Err(error),
        }
    }

    pub fn set_flag(&self, name: &str, on: bool) -> std::result::Result<(), AXError> {
        self.set(name, CFBoolean::new(on).as_ref())
    }

    /// Selects the first `length` UTF-16 units of a field.
    pub fn select(&self, length: usize) -> bool {
        let mut range = CFRange {
            location: 0,
            length: length as isize,
        };
        // SAFETY: the pointee matches the type tag, and the call copies it.
        let value = unsafe { AXValue::new(AXValueType::CFRange, NonNull::from(&mut range).cast()) };
        value.is_some_and(|value| self.set("AXSelectedTextRange", value.as_ref()).is_ok())
    }

    pub fn is_secure(&self) -> bool {
        [self.text("AXSubrole"), self.text("AXRole")]
            .iter()
            .any(|kind| kind.as_deref() == Some("AXSecureTextField"))
    }

    pub fn at(&self, point: Point) -> Option<Ax> {
        let mut element: *const AXUIElement = ptr::null();
        // SAFETY: on success `element` holds a reference we own.
        unsafe {
            let error = self.0.copy_element_at_position(
                point.x as f32,
                point.y as f32,
                NonNull::from(&mut element),
            );
            if error != AXError::Success {
                return None;
            }
            NonNull::new(element.cast_mut()).map(|element| Ax(CFRetained::from_raw(element)))
        }
    }

    /// The window server's number for a window. The call is not in Apple's headers, so it is
    /// looked up at run time and callers match by position when it is missing.
    pub fn window_number(&self) -> Option<u32> {
        type GetWindow = unsafe extern "C" fn(*const AXUIElement, *mut u32) -> i32;
        static LOOKUP: std::sync::OnceLock<Option<GetWindow>> = std::sync::OnceLock::new();
        let get = (*LOOKUP.get_or_init(|| {
            let found = lookup(c"_AXUIElementGetWindow")?;
            // SAFETY: this is the function's signature, unchanged since 10.5.
            Some(unsafe { std::mem::transmute::<*mut c_void, GetWindow>(found.as_ptr()) })
        }))?;
        let mut number = 0;
        // SAFETY: both pointers are valid for the call.
        let error = unsafe { get(&*self.0, &mut number) };
        (error == 0 && number != 0).then_some(number)
    }
}

/// A system function that Apple's headers leave out, or `None` where it does not exist.
pub fn lookup(symbol: &CStr) -> Option<NonNull<c_void>> {
    unsafe extern "C" {
        fn dlsym(handle: *mut c_void, symbol: *const std::ffi::c_char) -> *mut c_void;
    }
    // RTLD_DEFAULT
    let everywhere = -2isize as *mut c_void;
    // SAFETY: the name is a C string and the call only searches loaded libraries.
    NonNull::new(unsafe { dlsym(everywhere, symbol.as_ptr()) })
}

pub fn rect(point: CGPoint, size: CGSize) -> Rect {
    Rect {
        x: point.x,
        y: point.y,
        width: size.width,
        height: size.height,
    }
}

pub fn names(names: &[&str]) -> CFRetained<CFArray> {
    let names: Vec<_> = names.iter().map(|name| CFString::from_str(name)).collect();
    let refs: Vec<&CFString> = names.iter().map(|name| &**name).collect();
    let array = CFArray::from_objects(&refs);
    // SAFETY: only forgets the element type.
    unsafe { CFRetained::cast_unchecked(array) }
}
