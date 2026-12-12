import { OpenLayersMapViewStateParams, OpenLayersMapViewStateInterface } from '@mapconductor/js-for-openlayers';
export { OpenLayersConfig, OpenLayersDesign, OpenLayersMapDesignType, OpenLayersMapViewController, OpenLayersMapViewHolder, OpenLayersMapViewState, OpenLayersMapViewStateInterface, OpenLayersMapViewStateParams, OpenLayersProvider } from '@mapconductor/js-for-openlayers';
import * as react from 'react';
import { CSSProperties, ReactNode } from 'react';
import { MapViewBaseProps, GeoRectBounds, MarkerTilingOptions, PolylineTilingOptions, CircleTilingOptions } from '@mapconductor/js-sdk-core';
import { MapOptions } from 'ol/Map';

declare function useOpenLayersMapViewState(params?: OpenLayersMapViewStateParams): OpenLayersMapViewStateInterface;

interface OpenLayersMapViewProps extends MapViewBaseProps<OpenLayersMapViewStateInterface> {
    maxZoom?: number;
    minZoom?: number;
    /** Restricts panning/zooming so the viewport cannot leave this rectangle. */
    restrictBounds?: GeoRectBounds;
    className?: string;
    containerStyle?: CSSProperties;
    options?: Omit<MapOptions, 'target'>;
    onError?: (error: Error) => void;
    children?: ReactNode;
    markerTilingOptions?: MarkerTilingOptions;
    /**
     * When to draw polylines as raster tiles ({@link PolylineTilingOptions.Default} if omitted).
     * Read when the map is created; a later value applies from the next time the polylines are
     * handed to the map.
     */
    polylineTilingOptions?: PolylineTilingOptions;
    /**
     * When to draw circles as raster tiles ({@link CircleTilingOptions.Default} if omitted).
     * Read when the map is created; a later value applies from the next time the circles are
     * handed to the map.
     */
    circleTilingOptions?: CircleTilingOptions;
}
declare function OpenLayersMapView({ state, mapStyle, onStyleDiagnostics, onMapLoaded, onMapClick, onMapLongClick, onCameraMoveStart, onCameraMove, onCameraMoveEnd, maxZoom, minZoom, restrictBounds, cameraRestriction, className, containerStyle, options, onError, children, markerTilingOptions, polylineTilingOptions, circleTilingOptions, }: OpenLayersMapViewProps): react.JSX.Element;

export { OpenLayersMapView, useOpenLayersMapViewState };
export type { OpenLayersMapViewProps };
