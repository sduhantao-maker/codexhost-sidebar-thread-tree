// Keep test waits out of spies that count the plugin's frame requests.
const requestFrame = window.requestAnimationFrame.bind(window);

/** Give mutation observers a turn to schedule a redraw and let that frame finish. */
export async function afterFrames(): Promise<void> {
  for (let frame = 0; frame < 2; frame += 1) {
    await new Promise<void>((resolve) => requestFrame(() => resolve()));
  }
}
