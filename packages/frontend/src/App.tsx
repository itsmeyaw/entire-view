import { useEffect, useState } from "react";
import { ProjectShell, type ProjectShellProps } from "./ProjectShell";

function App(shellProps: Omit<ProjectShellProps, "navigate"> = {}) {
  const [path, setPath] = useState(window.location.pathname);
  useEffect(() => {
    const canonicalizeRoot = () => {
      if (window.location.pathname === "/") {
      window.history.replaceState({}, "", "/sessions");
      setPath("/sessions");
      } else {
        setPath(window.location.pathname);
      }
    };
    canonicalizeRoot();
    const onPopState = () => canonicalizeRoot();
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);
  return <div data-route={path}><ProjectShell {...shellProps} navigate={(next) => { window.history.pushState({}, "", next); setPath(next); }} /></div>;
}

export default App;
