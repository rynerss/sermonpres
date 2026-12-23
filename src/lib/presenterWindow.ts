/** Opens (or focuses) the presenter/projector window. */
export function openPresenterWindow(): void {
  const url = `${window.location.origin}${window.location.pathname}#/present`;
  const win = window.open(url, 'sermonpres-presenter', 'width=1280,height=800');
  win?.focus();
}
