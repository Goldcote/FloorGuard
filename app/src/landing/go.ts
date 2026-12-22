import { setMode } from "../demo/mode";

/** Open a page of the demo, whatever mode the visitor was in. */
export const openDemo = (path: string) => () => {
  setMode("demo", false);
  window.location.hash = path;
};
