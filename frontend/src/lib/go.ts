/** Leaves the page for an address of the server or of a sign-in provider. In a file of its own, so that a test can
 * see where a button leads. */
export function go(url: string): void {
  window.location.assign(url)
}
