/**
 * Fox's command. `t3` belongs to T3 Code and `fox` to foxdb, and all three can be on one PATH.
 * Fox sessions also get a `t3`, because agents and scripts written for T3 Code call it.
 */
export const FOX_COMMAND = "fox-app";
export const T3_CODE_COMMAND = "t3";

/** The folder of session commands. It is on PATH only inside Fox, so hints must not count on it. */
export const SESSION_BIN_DIRECTORY = "fox-session-bin";
