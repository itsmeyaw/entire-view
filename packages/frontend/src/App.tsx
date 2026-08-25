import { useEffect, useState } from "react";
import { ProjectShell } from "./ProjectShell";

function App() {
  const [path, setPath] = useState(window.location.pathname);
  useEffect(() => {
    if (window.location.pathname === "/") {
      window.history.replaceState({}, "", "/sessions");
      setPath("/sessions");
    }
    const onPopState = () => setPath(window.location.pathname);
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);
  return <div data-route={path}><ProjectShell navigate={(next) => { window.history.pushState({}, "", next); setPath(next); }} /></div>;
}

export default App;
