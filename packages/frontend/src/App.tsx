import { ProjectShell } from "./ProjectShell";

function App() {
  if (window.location.pathname !== "/sessions") {
    window.history.replaceState({}, "", "/sessions");
  }
  return <ProjectShell />;
}

export default App;
