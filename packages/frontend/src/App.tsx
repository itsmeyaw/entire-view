import { useEffect, useState } from "react";
import { ProjectShell, type ProjectShellProps } from "./ProjectShell";
import { CanonicalSessionDetail } from "./CanonicalSessionDetail";
import { fetchCanonicalSession } from "@/lib/api";

function App(shellProps: Omit<ProjectShellProps, "navigate"> & { fetchCanonicalSession?: typeof fetchCanonicalSession } = {}) {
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
  const navigate = (next: string) => { window.history.pushState({}, "", next); setPath(next); };
  const match = path.match(/^\/sessions\/([^/]+)$/);
  return <div data-route={path}>{match ? <CanonicalSessionDetail sessionId={decodeURIComponent(match[1])} fetchSession={shellProps.fetchCanonicalSession} subscribe={shellProps.subscribeToSnapshots} onBack={() => navigate("/sessions")} /> : <ProjectShell {...shellProps} navigate={navigate} />}</div>;
}

export default App;
