export class EditorNavigation {
  #generation = 0;
  #closedAt = 0;

  pick() {
    this.#generation++;
  }

  closeWindow() {
    this.#closedAt = ++this.#generation;
  }

  capture(isDetached?: () => boolean) {
    const start = this.#generation;
    const detached = isDetached?.();
    const unchanged = () => start === this.#generation;

    // Docked row placement may follow a new pick, but never reopen a window the user closed.
    const mayOpenRow = () =>
      unchanged() || (!detached && !isDetached?.() && this.#closedAt <= start);

    return { unchanged, mayOpenRow };
  }
}
