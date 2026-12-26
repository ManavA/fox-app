/**
 * Fox's data directory under the user's home. T3 Code keeps its own in `.t3`: both apps change the
 * same database one way, so sharing it can lock the older one out.
 */
export const FOX_HOME_DIRECTORY = ".fox";
