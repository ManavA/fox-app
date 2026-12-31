#include "CGhostty.h"
#include <CoreGraphics/CoreGraphics.h>
#include <pthread.h>
#include <stdlib.h>

static bool png(void *ctx, const GhosttyAllocator *allocator,
                const uint8_t *data, size_t count, GhosttySysImage *out) {
  (void)ctx;
  CGDataProviderRef provider =
      CGDataProviderCreateWithData(NULL, data, count, NULL);
  if (!provider)
    return false;
  CGImageRef image = CGImageCreateWithPNGDataProvider(
      provider, NULL, false, kCGRenderingIntentDefault);
  CGDataProviderRelease(provider);
  if (!image)
    return false;
  size_t w = CGImageGetWidth(image), h = CGImageGetHeight(image);
  if (!w || !h || w > 8192 || h > 8192 || w * h > 2500000) {
    CGImageRelease(image);
    return false;
  }
  size_t n = w * h * 4;
  uint8_t *bytes = ghostty_alloc(allocator, n);
  if (!bytes) {
    CGImageRelease(image);
    return false;
  }
  CGColorSpaceRef space = CGColorSpaceCreateDeviceRGB();
  CGContextRef c = CGBitmapContextCreate(bytes, w, h, 8, w * 4, space,
                                         kCGImageAlphaPremultipliedLast);
  CGColorSpaceRelease(space);
  if (!c) {
    CGImageRelease(image);
    ghostty_free(allocator, bytes, n);
    return false;
  }
  CGContextSetBlendMode(c, kCGBlendModeCopy);
  CGContextDrawImage(c, CGRectMake(0, 0, w, h), image);
  CGContextRelease(c);
  CGImageRelease(image);
  for (size_t i = 0; i < n; i += 4) {
    unsigned alpha = bytes[i + 3];
    if (alpha && alpha < 255)
      for (int j = 0; j < 3; j++)
        bytes[i + j] = bytes[i + j] * 255 / alpha;
  }
  *out = (GhosttySysImage){w, h, bytes, n};
  return true;
}
static void configure_png(void) {
  ghostty_sys_set(GHOSTTY_SYS_OPT_DECODE_PNG, (const void *)png);
}

struct FoxVT {
  GhosttyTerminal terminal;
  GhosttySearch search;
  GhosttyRenderState state;
  GhosttyRenderStateRowIterator rows;
  GhosttyRenderStateRowCells cells;
  GhosttyRenderStateColors colors;
  GhosttyKeyEncoder keyboard;
  GhosttyMouseEncoder mouse;
  GhosttyRenderStateImageIterator images;
  bool wrapped;
};
GhosttyTerminal ft_terminal(FoxVT *v) { return v->terminal; }
void ft_free(FoxVT *v) {
  ghostty_search_free(v->search);
  ghostty_render_state_image_iterator_free(v->images);
  ghostty_mouse_encoder_free(v->mouse);
  ghostty_key_encoder_free(v->keyboard);
  ghostty_render_state_row_cells_free(v->cells);
  ghostty_render_state_row_iterator_free(v->rows);
  ghostty_render_state_free(v->state);
  ghostty_terminal_free(v->terminal);
  free(v);
}
FoxVT *ft_new(uint16_t cols, uint16_t rows) {
  static pthread_once_t once = PTHREAD_ONCE_INIT;
  pthread_once(&once, configure_png);
  FoxVT *v = calloc(1, sizeof(*v));
  if (!v)
    return NULL;
  if (ghostty_terminal_new(NULL, &v->terminal, cols, rows) ||
      ghostty_render_state_new(NULL, &v->state) ||
      ghostty_render_state_row_iterator_new(NULL, &v->rows) ||
      ghostty_render_state_row_cells_new(NULL, &v->cells) ||
      ghostty_render_state_image_iterator_new(NULL, &v->images) ||
      ghostty_mouse_encoder_new(NULL, &v->mouse) ||
      ghostty_key_encoder_new(NULL, &v->keyboard)) {
    ft_free(v);
    return NULL;
  }
  ghostty_terminal_resize(v->terminal, cols, rows, 9, 19);
  ghostty_render_state_set(v->state, GHOSTTY_RENDER_STATE_OPT_OVERSCAN,
                           &(GhosttyRenderStateOverscan){.above = 1});
  // VT prunes complete pages. Leave room for a page at the history boundary.
  size_t bytes = 32 * 1024 * 1024, lines = 11000;
  ghostty_terminal_set(v->terminal, GHOSTTY_TERMINAL_OPT_SCROLLBACK_MAX_BYTES,
                       &bytes);
  ghostty_terminal_set(v->terminal, GHOSTTY_TERMINAL_OPT_SCROLLBACK_MAX_LINES,
                       &lines);
  ghostty_terminal_set(v->terminal, GHOSTTY_TERMINAL_OPT_COLOR_FOREGROUND,
                       &(GhosttyColorRgb){218, 225, 234});
  ghostty_terminal_set(v->terminal, GHOSTTY_TERMINAL_OPT_COLOR_BACKGROUND,
                       &(GhosttyColorRgb){20, 23, 29});
  return v;
}
static uint32_t rgb(GhosttyColorRgb c) {
  return (c.r << 16) | (c.g << 8) | c.b;
}
FoxFrame ft_frame(FoxVT *v) {
  GhosttyRenderStateCursor c = {.size = sizeof(c)};
  v->colors.size = sizeof(v->colors);
  ghostty_render_state_update(v->state, v->terminal);
  ghostty_render_state_get(v->state, GHOSTTY_RENDER_STATE_DATA_ROW_ITERATOR,
                           &v->rows);
  ghostty_render_state_get(v->state, GHOSTTY_RENDER_STATE_DATA_COLORS,
                           &v->colors);
  ghostty_render_state_get(v->state, GHOSTTY_RENDER_STATE_DATA_CURSOR, &c);
  ghostty_render_state_get(v->state, GHOSTTY_RENDER_STATE_DATA_IMAGE_ITERATOR,
                           &v->images);
  return (FoxFrame){
      rgb(v->colors.background),
      v->colors.cursor_has_value ? rgb(v->colors.cursor) : 0xb0cffd,
      c.viewport_x - c.wide_tail, c.viewport_y,
      c.visible && c.viewport_has_value ? (int)c.visual_style : -1, c.blinking};
}
bool ft_row(FoxVT *v, int32_t *y) {
  uint16_t index;
  if (!ghostty_render_state_row_iterator_next_dirty(v->rows, &index))
    return false;
  ghostty_render_state_row_get(v->rows,
                               GHOSTTY_RENDER_STATE_ROW_DATA_VIEWPORT_Y, y);
  GhosttyRow row = 0;
  ghostty_render_state_row_get(v->rows, GHOSTTY_RENDER_STATE_ROW_DATA_RAW,
                               &row);
  ghostty_row_get(row, GHOSTTY_ROW_DATA_WRAP, &v->wrapped);
  return !ghostty_render_state_row_get(
      v->rows, GHOSTTY_RENDER_STATE_ROW_DATA_CELLS, &v->cells);
}
bool ft_cell(FoxVT *v, FoxCell *c) {
  if (!ghostty_render_state_row_cells_next(v->cells))
    return false;
  GhosttyStyle style = {0};
  GhosttyCell raw = 0;
  GhosttyCellWide wide = 0;
  GhosttyBuffer data = {.ptr = c->text, .cap = sizeof(c->text)};
  GhosttyColorRgb fg = v->colors.foreground, bg = v->colors.background;
#define GET(k, p)                                                              \
  ghostty_render_state_row_cells_get(                                          \
      v->cells, GHOSTTY_RENDER_STATE_ROW_CELLS_DATA_##k, p)
  GET(RAW, &raw);
  GET(STYLE, &style);
  GET(FG_COLOR, &fg);
  GET(BG_COLOR, &bg);
  c->count = GET(GRAPHEMES_UTF8, &data) == GHOSTTY_SUCCESS ? data.len : 0;
#undef GET
  ghostty_cell_get(raw, GHOSTTY_CELL_DATA_WIDE, &wide);
  ghostty_cell_get(raw, GHOSTTY_CELL_DATA_HAS_HYPERLINK, &c->linked);
  c->wrapped = v->wrapped;
  GhosttyCellSemanticContent semantic = GHOSTTY_CELL_SEMANTIC_OUTPUT;
  ghostty_cell_get(raw, GHOSTTY_CELL_DATA_SEMANTIC_CONTENT, &semantic);
  c->input = semantic == GHOSTTY_CELL_SEMANTIC_INPUT;
  c->width = wide == GHOSTTY_CELL_WIDE_WIDE     ? 2
             : wide == GHOSTTY_CELL_WIDE_NARROW ? 1
                                                : 0;
  c->flags = style.flags;
  c->fg = rgb(fg);
  c->bg = rgb(bg);
  if (style.flags & GHOSTTY_STYLE_FLAG_INVERSE) {
    c->fg = rgb(bg);
    c->bg = rgb(fg);
  }
  GhosttyStyleColor u = style.underline_color;
  c->underline = u.tag == GHOSTTY_STYLE_COLOR_RGB ? rgb(u.value.rgb)
                 : u.tag == GHOSTTY_STYLE_COLOR_PALETTE
                     ? rgb(v->colors.palette[u.value.palette])
                     : c->fg;
  return true;
}
void ft_clean(FoxVT *v) { ghostty_render_state_clean(v->state); }
size_t ft_link(FoxVT *v, int x, int y, uint8_t *out, size_t cap) {
  GhosttyGridRef ref;
  GhosttyPoint p = {.tag = GHOSTTY_POINT_TAG_VIEWPORT,
                    .value.coordinate = {x, y}};
  size_t n = 0;
  if (ghostty_terminal_grid_ref(v->terminal, p, &ref))
    return 0;
  return ghostty_grid_ref_hyperlink_uri(&ref, out, cap, &n) ? 0 : n;
}
GhosttyTerminalScrollbar ft_scroll(FoxVT *v, int delta) {
  GhosttyTerminalScrollbar s = {0};
  if (delta)
    ghostty_terminal_scroll_viewport(
        v->terminal, (GhosttyTerminalScrollViewport){
                         .tag = GHOSTTY_TERMINAL_SCROLL_VIEWPORT_DELTA,
                         .value.delta = delta});
  ghostty_terminal_get(v->terminal, GHOSTTY_TERMINAL_DATA_SCROLLBAR, &s);
  return s;
}
bool ft_tracking(FoxVT *v) {
  bool active = false;
  ghostty_terminal_get(v->terminal, GHOSTTY_TERMINAL_DATA_MOUSE_TRACKING,
                       &active);
  return active;
}
bool ft_alternate_screen(FoxVT *v) {
  GhosttyTerminalScreen screen = GHOSTTY_TERMINAL_SCREEN_PRIMARY;
  return ghostty_terminal_get(v->terminal, GHOSTTY_TERMINAL_DATA_ACTIVE_SCREEN,
                              &screen) == GHOSTTY_SUCCESS &&
         screen == GHOSTTY_TERMINAL_SCREEN_ALTERNATE;
}
bool ft_bracketed(FoxVT *v) {
  GhosttyTerminalModeConfig config = {.mode = GHOSTTY_MODE_BRACKETED_PASTE};
  ghostty_terminal_get(v->terminal, GHOSTTY_TERMINAL_DATA_MODE, &config);
  return config.value;
}

// macOS virtual key positions, independent of the active input source.
static const GhosttyKey keys[128] = {
#define K(name) GHOSTTY_KEY_##name
    K(A),
    K(S),
    K(D),
    K(F),
    K(H),
    K(G),
    K(Z),
    K(X),
    K(C),
    K(V),
    K(INTL_BACKSLASH),
    K(B),
    K(Q),
    K(W),
    K(E),
    K(R),
    K(Y),
    K(T),
    K(DIGIT_1),
    K(DIGIT_2),
    K(DIGIT_3),
    K(DIGIT_4),
    K(DIGIT_6),
    K(DIGIT_5),
    K(EQUAL),
    K(DIGIT_9),
    K(DIGIT_7),
    K(MINUS),
    K(DIGIT_8),
    K(DIGIT_0),
    K(BRACKET_RIGHT),
    K(O),
    K(U),
    K(BRACKET_LEFT),
    K(I),
    K(P),
    K(ENTER),
    K(L),
    K(J),
    K(QUOTE),
    K(K),
    K(SEMICOLON),
    K(BACKSLASH),
    K(COMMA),
    K(SLASH),
    K(N),
    K(M),
    K(PERIOD),
    K(TAB),
    K(SPACE),
    K(BACKQUOTE),
    K(BACKSPACE),
    0,
    K(ESCAPE),
    K(META_RIGHT),
    K(META_LEFT),
    K(SHIFT_LEFT),
    K(CAPS_LOCK),
    K(ALT_LEFT),
    K(CONTROL_LEFT),
    K(SHIFT_RIGHT),
    K(ALT_RIGHT),
    K(CONTROL_RIGHT),
    0,
    K(F17),
    K(NUMPAD_DECIMAL),
    0,
    K(NUMPAD_MULTIPLY),
    0,
    K(NUMPAD_ADD),
    0,
    K(NUMPAD_CLEAR),
    0,
    0,
    0,
    K(NUMPAD_DIVIDE),
    K(NUMPAD_ENTER),
    0,
    K(NUMPAD_SUBTRACT),
    K(F18),
    K(F19),
    K(NUMPAD_EQUAL),
    K(NUMPAD_0),
    K(NUMPAD_1),
    K(NUMPAD_2),
    K(NUMPAD_3),
    K(NUMPAD_4),
    K(NUMPAD_5),
    K(NUMPAD_6),
    K(NUMPAD_7),
    K(F20),
    K(NUMPAD_8),
    K(NUMPAD_9),
    K(INTL_YEN),
    K(INTL_RO),
    K(NUMPAD_COMMA),
    K(F5),
    K(F6),
    K(F7),
    K(F3),
    K(F8),
    K(F9),
    K(KANA_MODE),
    K(F11),
    0,
    K(F13),
    K(F16),
    K(F14),
    0,
    K(F10),
    0,
    K(F12),
    0,
    K(F15),
    K(INSERT),
    K(HOME),
    K(PAGE_UP),
    K(DELETE),
    K(F4),
    K(END),
    K(F2),
    K(PAGE_DOWN),
    K(F1),
    K(ARROW_LEFT),
    K(ARROW_RIGHT),
    K(ARROW_DOWN),
    K(ARROW_UP),
    0
#undef K
};
size_t ft_key(FoxVT *v, uint16_t code, int action, int mods, int consumed,
              uint32_t base, const uint8_t *text, size_t len, uint8_t *out,
              size_t cap) {
  GhosttyKeyEvent e;
  if (ghostty_key_event_new(NULL, &e))
    return 0;
  ghostty_key_encoder_set_from_terminal(v->keyboard, v->terminal);
  if ((mods & GHOSTTY_MODS_ALT) && !(consumed & GHOSTTY_MODS_ALT))
    ghostty_key_encoder_set(v->keyboard,
                            GHOSTTY_KEY_ENCODER_OPT_MACOS_OPTION_AS_ALT,
                            &(GhosttyOptionAsAlt){GHOSTTY_OPTION_AS_ALT_TRUE});
  ghostty_key_event_set_action(e, action);
  ghostty_key_event_set_key(e, code < 128 ? keys[code] : 0);
  ghostty_key_event_set_mods(e, mods);
  ghostty_key_event_set_consumed_mods(e, consumed);
  ghostty_key_event_set_unshifted_codepoint(e, base);
  ghostty_key_event_set_utf8(e, (GhosttyString){text, len});
  size_t n = 0;
  GhosttyResult r = ghostty_key_encoder_encode(v->keyboard, e, out, cap, &n);
  ghostty_key_event_free(e);
  return r ? 0 : n;
}
size_t ft_mouse(FoxVT *v, int action, int button, int mods, float x, float y,
                int w, int h, uint8_t *out, size_t cap) {
  GhosttyMouseEvent e;
  if (ghostty_mouse_event_new(NULL, &e))
    return 0;
  ghostty_mouse_encoder_set_from_terminal(v->mouse, v->terminal);
  GhosttyMouseEncoderSize size = {.size = sizeof(size),
                                  .screen_width = w,
                                  .screen_height = h,
                                  .cell_width = 9,
                                  .cell_height = 19};
  ghostty_mouse_encoder_set(v->mouse, GHOSTTY_MOUSE_ENCODER_OPT_SIZE, &size);
  ghostty_mouse_encoder_set(v->mouse,
                            GHOSTTY_MOUSE_ENCODER_OPT_ANY_BUTTON_PRESSED,
                            &(bool){button != 0});
  ghostty_mouse_event_set_action(e, action);
  if (button)
    ghostty_mouse_event_set_button(e, button);
  ghostty_mouse_event_set_mods(e, mods);
  ghostty_mouse_event_set_position(e, (GhosttyMousePosition){x, y});
  size_t n = 0;
  GhosttyResult r = ghostty_mouse_encoder_encode(v->mouse, e, out, cap, &n);
  ghostty_mouse_event_free(e);
  return r ? 0 : n;
}

bool ft_image(FoxVT *v, FoxImage *out) {
  while (ghostty_render_state_image_iterator_next(v->images)) {
    GhosttyKittyGraphics graphics;
    if (ghostty_terminal_get(v->terminal, GHOSTTY_TERMINAL_DATA_KITTY_GRAPHICS,
                             &graphics))
      return false;
    uint32_t id;
#define PLACEMENT(key, field)                                                  \
  ghostty_render_state_image_get(                                              \
      v->images, GHOSTTY_RENDER_STATE_IMAGE_DATA_##key, &field)
    if (PLACEMENT(IMAGE_ID, id) || PLACEMENT(VIEWPORT_COL, out->col) ||
        PLACEMENT(VIEWPORT_ROW, out->row) || PLACEMENT(LAYER, out->layer) ||
        PLACEMENT(CELL_OFFSET_X, out->x) || PLACEMENT(CELL_OFFSET_Y, out->y) ||
        PLACEMENT(PIXEL_WIDTH, out->w) || PLACEMENT(PIXEL_HEIGHT, out->h) ||
        PLACEMENT(SOURCE_X, out->sx) || PLACEMENT(SOURCE_Y, out->sy) ||
        PLACEMENT(SOURCE_WIDTH, out->sw) || PLACEMENT(SOURCE_HEIGHT, out->sh))
      continue;
#undef PLACEMENT
    GhosttyKittyGraphicsImage image =
        ghostty_kitty_graphics_image(graphics, id);
#define IMAGE(key, field)                                                      \
  ghostty_kitty_graphics_image_get(                                            \
      image, GHOSTTY_KITTY_GRAPHICS_IMAGE_DATA_##key, &field)
    if (image && !IMAGE(WIDTH, out->width) && !IMAGE(HEIGHT, out->height) &&
        !IMAGE(FORMAT, out->format) && !IMAGE(PIXELS, out->pixels))
      return true;
#undef IMAGE
  }
  return false;
}

static GhosttyPoint point(int cols, int i) {
  return (GhosttyPoint){.tag = GHOSTTY_POINT_TAG_SCREEN,
                        .value.coordinate = {i % cols, i / cols}};
}
GhosttyString ft_selection(FoxVT *v, int cols, int start, int end, bool block) {
  GhosttySelection range = {.rectangle = block};
  GhosttyFormatter f = NULL;
  if (ghostty_terminal_grid_ref(v->terminal, point(cols, start), &range.start) ||
      ghostty_terminal_grid_ref(v->terminal, point(cols, end), &range.end) ||
      ghostty_formatter_terminal_new(NULL, &f, v->terminal))
    return (GhosttyString){0};
  uint8_t *p = NULL;
  size_t n = 0;
  if (!ghostty_formatter_set(f, GHOSTTY_FORMATTER_OPT_SELECTION, &range) &&
      !ghostty_formatter_set(f, GHOSTTY_FORMATTER_OPT_UNWRAP, &(bool){!block}) &&
      !ghostty_formatter_set(f, GHOSTTY_FORMATTER_OPT_TRIM, &(bool){true}))
    ghostty_formatter_format_alloc(f, NULL, &p, &n);
  ghostty_formatter_free(f);
  return (GhosttyString){p, n};
}

bool ft_find(FoxVT *v, GhosttyString needle, bool older, int cols,
             int *start, int *end) {
  if (!needle.len) {
    ghostty_search_free(v->search);
    v->search = NULL;
    return false;
  }
  GhosttySelection match;
  GhosttyPointCoordinate a, b;
  if ((!v->search && ghostty_search_new(NULL, &v->search, v->terminal)) ||
      ghostty_search_set(v->search, GHOSTTY_SEARCH_OPT_NEEDLE, &needle) ||
      ghostty_search_run(v->search) ||
      (older ? ghostty_search_select_next(v->search)
             : ghostty_search_select_prev(v->search)) ||
      ghostty_search_get(v->search, GHOSTTY_SEARCH_DATA_SELECTED_MATCH, &match) ||
      ghostty_terminal_point_from_grid_ref(v->terminal, &match.start,
                                          GHOSTTY_POINT_TAG_SCREEN, &a) ||
      ghostty_terminal_point_from_grid_ref(v->terminal, &match.end,
                                          GHOSTTY_POINT_TAG_SCREEN, &b))
    return false;
  *start = a.y * cols + a.x;
  *end = b.y * cols + b.x;
  return true;
}

size_t ft_find_status(FoxVT *v, size_t *selected) {
  size_t total = 0;
  *selected = 0;
  if (v->search) {
    size_t index;
    ghostty_search_get(v->search, GHOSTTY_SEARCH_DATA_TOTAL_MATCHES, &total);
    if (!ghostty_search_get(v->search, GHOSTTY_SEARCH_DATA_SELECTED_INDEX, &index))
      *selected = index + 1;
  }
  return total;
}

bool ft_primary_prompt(FoxVT *v, int cols, int row_index) {
  GhosttyGridRef ref;
  GhosttyRow row;
  GhosttyRowSemanticPrompt prompt;
  return !ghostty_terminal_grid_ref(v->terminal, point(cols, row_index * cols), &ref) &&
         !ghostty_grid_ref_row(&ref, &row) &&
         !ghostty_row_get(row, GHOSTTY_ROW_DATA_SEMANTIC_PROMPT, &prompt) &&
         prompt == GHOSTTY_ROW_SEMANTIC_PROMPT;
}

bool ft_command_region(FoxVT *v, int cols, int count, int clicked, int *first_input,
                       int *last_input, int *last_output) {
  int target = clicked / cols;
  int oldest = target > 400 ? target - 400 : 0;
  int prompt = target;
  while (prompt >= oldest && !ft_primary_prompt(v, cols, prompt))
    --prompt;
  if (prompt < oldest)
    return false;
  int end = prompt + 1;
  int rows = count / cols;
  while (end < rows && end - prompt <= 400 && !ft_primary_prompt(v, cols, end))
    ++end;
  *first_input = -1;
  *last_input = -1;
  *last_output = end * cols - 1;
  for (int i = prompt * cols; i < end * cols; ++i) {
    GhosttyGridRef ref;
    GhosttyCell cell;
    GhosttyCellSemanticContent semantic;
    uint32_t codepoint;
    if (ghostty_terminal_grid_ref(v->terminal, point(cols, i), &ref) ||
        ghostty_grid_ref_cell(&ref, &cell) ||
        ghostty_cell_get(cell, GHOSTTY_CELL_DATA_CODEPOINT, &codepoint) || !codepoint ||
        ghostty_cell_get(cell, GHOSTTY_CELL_DATA_SEMANTIC_CONTENT, &semantic))
      continue;
    if (semantic == GHOSTTY_CELL_SEMANTIC_INPUT) {
      if (*first_input < 0)
        *first_input = i;
      *last_input = i;
    } else if (*last_input >= 0 && semantic == GHOSTTY_CELL_SEMANTIC_OUTPUT) {
      break;
    }
  }
  return *first_input >= 0 && target < end;
}
