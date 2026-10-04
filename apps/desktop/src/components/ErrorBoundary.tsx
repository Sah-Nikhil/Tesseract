import { Component, type ErrorInfo, type ReactNode } from "react";
import { TriangleAlert } from "lucide-react";
import { Button } from "./ui/button";

/**
 * v0.31.1: a render error used to unmount the whole tree and leave a blank white
 * window with no message; only a WebView reload brought it back. Mounted twice: once
 * around the screen area in `App.tsx`, keyed by the route so the rail still works and
 * moving to another screen clears it, and once around everything in `main.tsx` for the
 * shell itself (loading, first run, the drawing editor).
 */
export default class ErrorBoundary extends Component<
  { children: ReactNode; resetKey?: string },
  { error: Error | null }
> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: unknown) {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("[ErrorBoundary]", error, info.componentStack);
  }

  componentDidUpdate(prev: { resetKey?: string }) {
    if (this.state.error && prev.resetKey !== this.props.resetKey) this.setState({ error: null });
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <div
        role="alert"
        className="flex h-screen flex-col items-center justify-center gap-3 bg-background p-8 text-center text-foreground"
      >
        <TriangleAlert className="size-6 text-destructive" />
        <h2 className="text-[15px] font-semibold">Something went wrong on this screen</h2>
        <p className="max-w-[560px] font-mono text-[12px] break-words text-muted-foreground">
          {error.message || String(error)}
        </p>
        <div className="flex gap-2">
          <Button variant="outline" size="sm" onClick={() => this.setState({ error: null })}>
            Try again
          </Button>
          <Button size="sm" onClick={() => window.location.reload()}>
            Reload
          </Button>
        </div>
      </div>
    );
  }
}
