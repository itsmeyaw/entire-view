import { useEffect, useState } from "react";
import { ProjectShell, type ProjectShellProps } from "./ProjectShell";
import { CanonicalSessionDetail } from "./CanonicalSessionDetail";
import { fetchCanonicalSession } from "@/lib/api";

function App(shellProps: Omit<ProjectShellProps, "navigate"> & { fetchCanonicalSession?: typeof fetchCanonicalSession } = {}) {
  const [location, setLocation] = useState(() => ({ path: window.location.pathname, search: window.location.search }));
  useEffect(() => {
    const canonicalizeRoot = () => {
      if (window.location.pathname === "/") {
       window.history.replaceState({}, "", `/sessions${window.location.search}`);
       setLocation({ path: "/sessions", search: window.location.search });
      } else {
         setLocation({ path: window.location.pathname, search: window.location.search });
      }
    };
    canonicalizeRoot();
    const onPopState = () => canonicalizeRoot();
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);
  const navigate = (next: string) => {
    const target = new URL(next, window.location.origin);
    if (/^\/sessions\/[^/]+$/.test(target.pathname) && !target.search && location.path === "/sessions") {
      target.search = location.search;
    }
    window.history.pushState({}, "", `${target.pathname}${target.search}`);
    setLocation({ path: window.location.pathname, search: window.location.search });
  };
  const match = location.path.match(/^\/sessions\/([^/]+)$/);
  return <div data-route={`${location.path}${location.search}`}>{match ? <CanonicalSessionDetail sessionId={decodeURIComponent(match[1])} fetchSession={shellProps.fetchCanonicalSession} subscribe={shellProps.subscribeToSnapshots} onBack={() => navigate(`/sessions${location.search}`)} /> : <ProjectShell {...shellProps} locationSearch={location.search} navigate={navigate} />}</div>;
}

export default App;
