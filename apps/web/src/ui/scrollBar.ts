/**
 * Writes how much width a scroll bar takes on this device into `--scroll-bar`: about 15px for a
 * classic one, 0 where scroll bars float over the content (touch screens, most Macs). The shared
 * scroller rule (ui/controls.scss) takes its reserved space out of the padding with it. Measured
 * once, at start: after a browser zoom that padding can be a few pixels off until the next load.
 */
export function measureScrollBar(): void {
  const probe = document.createElement('div');
  probe.style.cssText = 'position: fixed; width: 100px; overflow-y: scroll; visibility: hidden';
  document.body.append(probe);
  const width = probe.offsetWidth - probe.clientWidth;
  probe.remove();
  document.documentElement.style.setProperty('--scroll-bar', `${width}px`);
}
