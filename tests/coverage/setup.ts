import { afterEach, vi } from "vitest";
import { cleanup, configure } from "@testing-library/react";

// The first render of the whole App takes over a second when the suite runs in parallel with
// coverage on; the default 1 s for `findBy*`/`waitFor` made those tests fail by timing alone. This
// only waits longer for something that must still happen: no assertion changes.
configure({ asyncUtilTimeout: 5000 });

afterEach(() => {
  cleanup();
  if (typeof localStorage !== "undefined") localStorage.clear();
  vi.restoreAllMocks();
});
