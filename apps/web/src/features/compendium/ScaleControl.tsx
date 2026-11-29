import { compendiumScales, defaultCompendiumScale, useSettingsStore } from '../../stores/settings';
import { Popover } from '../../ui/Popover';
import styles from './Compendium.module.scss';

/** Compendium zoom (70–150 %), kept on this device: − / value / +. */
export function ScaleControl() {
  const scale = useSettingsStore((state) => state.device.compendiumScale);
  const updateDevice = useSettingsStore((state) => state.updateDevice);
  const index = Math.max(0, compendiumScales.indexOf(scale as (typeof compendiumScales)[number]));
  const setScale = (compendiumScale: number) => updateDevice({ compendiumScale });
  const step = (by: number) => setScale(compendiumScales[index + by] ?? scale);
  const reset = () => setScale(defaultCompendiumScale);
  return (
    <span className={styles.scale} role="group" aria-label="Compendium zoom">
      <button type="button" aria-label="Smaller" disabled={index === 0} onClick={() => step(-1)}>
        −
      </button>
      <Popover
        label="Cell zoom"
        triggerLabel={`Cell zoom ${scale}%`}
        trigger={<output onDoubleClick={reset}>{scale}%</output>}
        width={240}
      >
        {(close) => (
          <div className={styles.zoomControls}>
            <input
              type="range"
              aria-label="Cell zoom"
              aria-valuetext={`${scale}%`}
              min={0}
              max={compendiumScales.length - 1}
              value={index}
              onChange={(event) => setScale(compendiumScales[event.currentTarget.valueAsNumber])}
            />
            <button
              type="button"
              onClick={() => {
                reset();
                close();
              }}
            >
              Reset to {defaultCompendiumScale}%
            </button>
          </div>
        )}
      </Popover>
      <button
        type="button"
        aria-label="Larger"
        disabled={index === compendiumScales.length - 1}
        onClick={() => step(1)}
      >
        +
      </button>
    </span>
  );
}
