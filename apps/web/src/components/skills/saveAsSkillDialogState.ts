import { createThreadDialog } from "../chat/threadOverlayRetention";

export const saveAsSkillDialog = createThreadDialog("save-as-skill:dialog-thread");
export const openSaveAsSkillDialog = saveAsSkillDialog.open;
