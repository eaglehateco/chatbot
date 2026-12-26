import { render } from 'preact';

// Skeleton widget entry created by T00. Full Shadow DOM UI implemented by T12.
export function WidgetSkeleton() {
  return <div data-rechat-widget="skeleton" />;
}

export function mountWidget(container: HTMLElement): void {
  render(<WidgetSkeleton />, container);
}
