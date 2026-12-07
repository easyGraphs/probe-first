import { Component, type ReactNode } from 'react';

interface Props {
  /** What is being drawn, for the console message. */
  name: string;
  /** Shown in place of a child that threw while rendering. */
  fallback: ReactNode;
  children: ReactNode;
}

/**
 * Keeps one part's drawing code from taking the editor down: if a component's
 * Symbol or Panel throws, only that picture is replaced. Give it a `key` that
 * changes when it is worth trying again.
 */
export class Guard extends Component<Props, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: unknown) {
    console.error(`Drawing ${this.props.name} failed`, error);
  }

  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}
