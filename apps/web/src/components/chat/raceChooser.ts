let chooser: (() => void) | null = null;

/** The composer on screen offers its agent chooser here while a race can start. */
export function offerRaceChooser(open: () => void): () => void {
  chooser = open;
  return () => {
    if (chooser === open) chooser = null;
  };
}

export const readRaceChooser = () => chooser;
