/** A reason that goes inside a longer line, without the full stop of its own. */
export const bareReason = (reason: string) => reason.trim().replace(/[.。]+$/u, "");
