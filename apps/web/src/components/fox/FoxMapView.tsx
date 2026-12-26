import { T } from "gt-react";

import { FoxNotice } from "./FoxNotice";
import type { FoxWorkspace } from "./foxWorkspace";

export default function FoxMapView(_props: { readonly workspace: FoxWorkspace }) {
  return (
    <FoxNotice>
      <p>
        <T>The map is not ready yet. Use Code to look up a symbol and its callers.</T>
      </p>
    </FoxNotice>
  );
}
