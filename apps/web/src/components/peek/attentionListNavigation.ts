export const SHOW_ATTENTION_LIST = "fox:show-attention-list";

export function showAttentionList() {
  window.dispatchEvent(new Event(SHOW_ATTENTION_LIST));
}
