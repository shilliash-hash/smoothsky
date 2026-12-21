/** CR-96: two hubs joined by an arc. The same drawing is used in React lists and as an HTML string on the Leaflet radar. */
const PATHS = '<circle cx="4.5" cy="17" r="2.6"/><circle cx="19.5" cy="17" r="2.6"/><path d="M5.6 12.4C7.4 7.6 9.5 5.5 12 5.5s4.6 2.1 6.4 6.9"/><path d="M15.4 10.9l3.2 1.9 1.3-3.5"/>';
const ATTRS = 'viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"';

export const HUB_CONNECTION_SVG = `<svg ${ATTRS} width="15" height="15">${PATHS}</svg>`;

export function HubConnectionIcon({ className = "h-4 w-4" }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"
      className={`shrink-0 ${className}`} dangerouslySetInnerHTML={{ __html: PATHS }} />
  );
}
