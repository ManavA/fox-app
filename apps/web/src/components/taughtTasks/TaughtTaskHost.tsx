import { lazyPanel } from "../../lib/lazyPanel";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { useTaughtTaskView, useTeachesTasks } from "../../state/taughtTasks";

const TaughtTaskWindow = lazyPanel(() => import("./TaughtTaskWindow"));

export function TaughtTaskHost() {
  const primary = usePrimaryEnvironmentId();
  const environmentId = useTaughtTaskView(({ view }) => view?.environmentId) ?? primary;
  const teaches = useTeachesTasks(environmentId);
  return environmentId !== null && teaches ? (
    <TaughtTaskWindow key={environmentId} environmentId={environmentId} />
  ) : null;
}
