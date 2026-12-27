// oxlint-disable-next-line no-unused-vars -- Chrome evaluates this function in the page.
function pageFacts(part) {
  const LIMIT = 100_000;
  let element = document.body;
  if (part !== null) {
    try {
      element = document.querySelector(part);
    } catch {
      element = null;
    }
  }
  const shown = (candidate) => candidate.getClientRects().length > 0;
  const has = (selector) => [...document.querySelectorAll(selector)].some(shown);
  return {
    title: document.title,
    text: (element?.innerText ?? element?.textContent ?? "").trim().slice(0, LIMIT),
    found: element !== null,
    password: has('input[type="password"]'),
    challenge:
      /just a moment|attention required|are you (a )?(robot|human)|verify (that )?you are (a )?human|robot check/i.test(
        document.title,
      ) ||
      has(
        '#challenge-form, #challenge-running, iframe[src*="challenges.cloudflare.com"], iframe[src*="captcha"], .g-recaptcha, .h-captcha, #px-captcha',
      ),
  };
}
