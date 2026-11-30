import { memo } from 'react';
import { FinderPickerView } from './FinderPickerView';
import { FinderMarkers } from './FinderMarkers';

export {
  FinderPickerView,
  overlayPartAttribute,
  type PickerOption,
  type PickerSection,
} from './FinderPickerView';

type FinderPickerProps = Parameters<typeof FinderPickerView>[0];

export const FinderPicker = memo(function FinderPicker(
  props: Omit<FinderPickerProps, 'renderMarkers'>,
) {
  return (
    <FinderPickerView
      {...props}
      renderMarkers={(option) =>
        option.markerHashes && (
          <FinderMarkers hashes={option.markerHashes} flags={option.markerFlags} />
        )
      }
    />
  );
});
