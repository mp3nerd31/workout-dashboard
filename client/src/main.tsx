import { spaceQueryClient } from "@hatch/space-sdk/client";
import { QueryClientProvider } from "@tanstack/react-query";
import { Component, StrictMode, type ErrorInfo, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import "./theme.css";

class StartupBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  override componentDidCatch(_error: Error, _info: ErrorInfo): void {
    // The recovery screen below is intentionally self-contained.
  }

  override render(): ReactNode {
    if (!this.state.failed) return this.props.children;
    return (
      <main className="app-shell loading-shell" role="alert">
        <p className="display-small">The dashboard hit a loading error.</p>
        <p>Your workout data is still saved. Reload to reconnect.</p>
        <button className="primary-button" onClick={() => window.location.reload()}>Reload dashboard</button>
      </main>
    );
  }
}

const rootEl = document.querySelector<HTMLElement>("[data-generated-space-root]");
if (!rootEl) {
  throw new Error("missing generated space root element");
}

// Older builds registered the entire application bundle as a service worker.
// Retire that worker and its shell caches: stale hashed assets could strand the
// browser on a blank build. The boot guard in index.html handles the case
// where the stale worker kept this bundle from loading at all; this pass also
// catches registrations whose scope no longer prefix-matches the serving path
// (the artifact's path can move between the app and web shells). Workout
// drafts still persist in localStorage.
if ("serviceWorker" in navigator) {
  void navigator.serviceWorker.getRegistrations().then(async (registrations) => {
    await Promise.all(registrations
      .filter((registration) => window.location.href.startsWith(registration.scope) || registration.scope.includes("workout-dashboard"))
      .map((registration) => registration.unregister()));
    if ("caches" in window) {
      const names = await caches.keys();
      await Promise.all(names.filter((name) => name.startsWith("workout-dashboard-shell-")).map((name) => caches.delete(name)));
    }
  }).catch(() => {
    // Embedded browsers can deny service-worker access; the app remains usable.
  });
}

// Keep the shared query client and both root markers: the SDK uses them for
// safe-area insets and host chrome offsets.
createRoot(rootEl).render(
  <StrictMode>
    <QueryClientProvider client={spaceQueryClient}>
      <div className="hatch-space-root" data-hatch-space-root>
        <StartupBoundary><App /></StartupBoundary>
      </div>
    </QueryClientProvider>
  </StrictMode>,
);

// The bundle mounted: stand down the boot guard in index.html and remove any
// recovery panel it already showed.
const bootWindow = window as typeof window & {
  __workoutDashboardBooted?: boolean;
  __workoutBootTimer?: number;
};
bootWindow.__workoutDashboardBooted = true;
if (bootWindow.__workoutBootTimer !== undefined) window.clearTimeout(bootWindow.__workoutBootTimer);
document.getElementById("workout-boot-recovery")?.remove();
