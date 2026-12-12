import { useState } from 'react';
import {
  OpenLayersMapViewState,
  type OpenLayersMapViewStateInterface,
  type OpenLayersMapViewStateParams,
} from '@mapconductor/js-for-openlayers';

// The view state itself lives in @mapconductor/js-for-openlayers, shared with
// vue-for-openlayers. Only the React hook stays here.
export { OpenLayersMapViewState };
export type { OpenLayersMapViewStateInterface, OpenLayersMapViewStateParams };

export function useOpenLayersMapViewState(
  params: OpenLayersMapViewStateParams = {},
): OpenLayersMapViewStateInterface {
  const [state] = useState(() => new OpenLayersMapViewState(params));
  return state;
}
