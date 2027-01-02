/** What a scheduled run says last when it found nothing to tell. It then counts as a silent run. */
export const NOTHING_NEW = "Nothing new.";

export const saysNothingNew = (text: string) => /^nothing new\.?$/iu.test(text.trim());
