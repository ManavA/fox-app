export const OPEN_GOAL_PANEL = "fox:open-goal-panel";

export function openGoalPanel() {
  window.dispatchEvent(new Event(OPEN_GOAL_PANEL));
}
