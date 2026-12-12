import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import {
  InfoBubbleOverlay,
  MapContext,
  MapViewScope,
  MapServiceRegistryProvider,
  MapViewScopeProvider,
  MarkerAnimationLayer,
  MapAttributionOverlay,
  type InfoBubbleEntry,
  createMapContextValue,
} from '@mapconductor/js-sdk-react';
import {
  useMapViewStyle,
  useCameraRestriction,
  useMapUISettings, usePolylineTilingOptions, useCircleTilingOptions,
  useMarkerRenderingSupport,
} from '@mapconductor/js-sdk-react/internal';
import {
  MarkerTilingOptions, PolylineTilingOptions, CircleTilingOptions,
  createDefaultIcon,
  type GeoPoint,
  type GeoRectBounds,
  type MapCameraPosition,
  type MapViewBaseProps,
  type MarkerAnimationOverlayEntry,
  type OverlayCollector,
  mapViewStateInternal,
  markerIconExtentPx,
} from '@mapconductor/js-sdk-core';
import type { MapOptions } from 'ol/Map';
import {
  OpenLayersProvider,
  type OpenLayersConfig,
  type OpenLayersMapViewController,
} from '@mapconductor/js-for-openlayers';
import type { OpenLayersMapViewStateInterface } from './OpenLayersMapViewState';

export interface OpenLayersMapViewProps extends MapViewBaseProps<OpenLayersMapViewStateInterface> {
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

/**
 * While the 2D view fakes tilt with a CSS `rotateX` on the map, native
 * OpenLayers canvas markers would be flattened against the ground, so they're
 * hidden and their upright "billboards" are drawn here instead. A single
 * `<canvas>` (redrawn on a rAF so markers stay glued to the map during
 * pans/zooms/tilts) lives in the untransformed outer container and positions
 * each icon via the tilt-aware `toScreenOffset`. Only non-tiled markers are
 * drawn; tiled markers are painted by the raster tile layer, which is part of
 * the tilted map. The canvas is draw-only (`pointer-events: none`); clicks flow
 * through the map's click handler. Mirrors HERE's `HereTiltMarkerCanvas`.
 */
function OpenLayersTiltMarkerCanvas({
  controller,
  active,
}: {
  controller: OpenLayersMapViewController;
  active: boolean;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    if (!active) return;
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;

    const images = new Map<string, HTMLImageElement>();
    const imageFor = (url: string): HTMLImageElement | null => {
      let img = images.get(url);
      if (!img) {
        img = new Image();
        img.src = url;
        images.set(url, img);
      }
      return img.complete && img.naturalWidth > 0 ? img : null;
    };

    let raf = 0;
    const draw = () => {
      const parent = canvas.parentElement;
      const width = parent?.clientWidth ?? 0;
      const height = parent?.clientHeight ?? 0;
      const dpr = window.devicePixelRatio || 1;
      if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
        canvas.width = Math.round(width * dpr);
        canvas.height = Math.round(height * dpr);
        canvas.style.width = `${width}px`;
        canvas.style.height = `${height}px`;
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);

      const holder = controller.holder;
      const items = controller
        .getNonTiledMarkerStates()
        // Markers currently animating (Drop/Bounce) are drawn by the screen-space
        // animation overlay; drawing them here too would leave a static duplicate.
        .filter(marker => marker.getAnimation() == null)
        .map(marker => {
          const bitmapIcon = (marker.icon ?? createDefaultIcon()).toBitmapIcon();
          // Null before OpenLayers' first frame; such a marker waits for the next draw.
          const screen = holder.toScreenOffset(marker.position);
          return screen && { bitmapIcon, x: screen.x, y: screen.y, zIndex: marker.zIndex ?? 0 };
        })
        .filter((item): item is NonNullable<typeof item> => item != null)
        // A larger zIndex paints last (in front), as on the native markers; on a
        // tie, nearer markers (lower on screen) paint last so they overlap those
        // behind them, matching the tilted perspective, and on the same screen
        // row the left one does. This is markerDrawOrder's rule with the bearing
        // applied, read straight off the screen.
        .sort((a, b) => (a.zIndex - b.zIndex) || (a.y - b.y) || (b.x - a.x));

      for (const { bitmapIcon, x, y } of items) {
        const img = imageFor(bitmapIcon.url);
        if (!img) continue;
        const { width: w, height: h } = bitmapIcon.size;
        ctx.drawImage(img, x - bitmapIcon.anchor.x * w, y - bitmapIcon.anchor.y * h, w, h);
      }
      raf = requestAnimationFrame(draw);
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [active, controller]);

  if (!active) return null;
  return (
    <canvas
      ref={canvasRef}
      style={{ position: 'absolute', inset: 0, zIndex: 600, pointerEvents: 'none' }}
    />
  );
}

export function OpenLayersMapView({
  state,
  mapStyle,
  onStyleDiagnostics,
  onMapLoaded,
  onMapClick,
  onMapLongClick,
  onCameraMoveStart,
  onCameraMove,
  onCameraMoveEnd,
  maxZoom,
  minZoom,
  restrictBounds,
  cameraRestriction,
  className,
  containerStyle,
  options,
  onError,
  children,
  markerTilingOptions,
  polylineTilingOptions,
  circleTilingOptions,
}: OpenLayersMapViewProps) {
  const outerContainerRef = useRef<HTMLDivElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const [provider] = useState(() => new OpenLayersProvider());
  const [scope] = useState(() => new MapViewScope());
  const [controller, setController] = useState<OpenLayersMapViewController | null>(null);

  // 地図の見た目。何が起きるかはこのバックエンドが宣言した能力で決まるので、
  // ここにプロバイダ固有の分岐は無い。
  useMapViewStyle(state, controller, mapStyle, onStyleDiagnostics);
  const [isReady, setIsReady] = useState(false);
  // `onMapLoaded` と同じ瞬間を「値」として持つ。イベントを取り逃した後から
  // マウントした子（examples の Three.js overlay 等）も読めるようにするため。
  const [isLoaded, setIsLoaded] = useState(false);
  const typedControllerRef = useRef<OpenLayersMapViewController | null>(null);
  const bridgeUnsubs = useRef<(() => void)[]>([]);
  const [bubbleEntries, setBubbleEntries] = useState<InfoBubbleEntry[]>([]);
  const [animationEntries, setAnimationEntries] = useState<MarkerAnimationOverlayEntry[]>([]);
  const [, setCameraTick] = useState(0);
  const [visualTilt, setVisualTilt] = useState(() => state.cameraPosition.tilt);
  const [visualBearing, setVisualBearing] = useState(() => state.cameraPosition.bearing);
  const experimentalTilt = Math.min(60, Math.abs(visualTilt));
  // The plane's transform tilts the native canvas markers flat and turns them with
  // the map, so while it tilts or rotates they're hidden and drawn as upright
  // canvas billboards instead.
  const usesBillboards = experimentalTilt > 0.5 || Math.abs(visualBearing) > 0.01;
  // The plane has to cover the viewport whatever the angle. Undoing the tilt
  // stretches the viewport to H / cos(tilt) along the screen's vertical, and
  // undoing the rotation turns that rectangle by the bearing; a square as wide
  // as its diagonal covers it at every bearing. A fixed 200% plane does not:
  // turned 90 or 270 degrees, its height becomes the screen width, which a
  // wide viewport outgrows and shows grey bands at the sides.
  const [viewportSize, setViewportSize] = useState<{ width: number; height: number } | null>(null);
  useEffect(() => {
    const outer = outerContainerRef.current;
    if (!outer) return;
    const update = () => {
      const width = outer.clientWidth;
      const height = outer.clientHeight;
      setViewportSize(prev => (prev?.width === width && prev?.height === height ? prev : { width, height }));
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(outer);
    return () => observer.disconnect();
  }, []);
  const planeSide = viewportSize
    ? Math.ceil(Math.hypot(
        viewportSize.width,
        viewportSize.height / Math.cos((experimentalTilt * Math.PI) / 180),
      ))
    : null;
  const mapPlaneStyle: CSSProperties = {
    position: 'absolute',
    left: '50%',
    top: '50%',
    width: planeSide != null ? `${planeSide}px` : '200%',
    height: planeSide != null ? `${planeSide}px` : '200%',
    // Transforms apply right to left: turn the map first, then tilt it about
    // the *screen* x axis. The other order tilts along the map's own axis,
    // which leans the map sideways whenever it is rotated.
    transform: `translate(-50%, -50%) rotateX(${experimentalTilt}deg) rotateZ(${visualBearing}deg)`,
    transformOrigin: '50% 50%',
    transformStyle: 'flat',
    willChange: 'transform',
    backfaceVisibility: 'hidden',
  };

  const onMapLoadedRef = useRef(onMapLoaded);
  const onMapClickRef = useRef(onMapClick);
  const onMapLongClickRef = useRef(onMapLongClick);
  const onCameraMoveStartRef = useRef(onCameraMoveStart);
  const onCameraMoveRef = useRef(onCameraMove);
  const onCameraMoveEndRef = useRef(onCameraMoveEnd);
  const onErrorRef = useRef(onError);
  onMapLoadedRef.current = onMapLoaded;
  onMapClickRef.current = onMapClick;
  onMapLongClickRef.current = onMapLongClick;
  onCameraMoveStartRef.current = onCameraMoveStart;
  onCameraMoveRef.current = onCameraMove;
  onCameraMoveEndRef.current = onCameraMoveEnd;
  onErrorRef.current = onError;

  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      typedControllerRef.current?.getMap().updateSize();
    });
    return () => cancelAnimationFrame(frame);
  }, [visualTilt, visualBearing, planeSide]);

  // Swap between native canvas markers (flat, north-up) and upright canvas
  // billboards (tilted or rotated): hide the native marker layer meanwhile.
  useEffect(() => {
    controller?.setNativeMarkersVisible(!usesBillboards);
  }, [controller, usesBillboards]);

  useEffect(() => {
    if (!containerRef.current) return;
    const outerContainer = outerContainerRef.current;
    let cancelled = false;
    setIsReady(false);
    setIsLoaded(false);

    const config: OpenLayersConfig = {
      container: containerRef.current,
      initCameraPosition: state.cameraPosition,
      mapDesignType: state.mapDesignType,
      maxZoom,
      minZoom,
      restrictBounds,
      markerTilingOptions,
      polylineTilingOptions,
      circleTilingOptions,
      options,
    };

    provider.initialize(config).then(rawController => {
      if (cancelled) return;
      const ctrl = rawController as OpenLayersMapViewController;
      typedControllerRef.current = ctrl;
      const controls = containerRef.current?.querySelectorAll<HTMLElement>('.ol-control');
      controls?.forEach(control => outerContainer?.appendChild(control));
      mapViewStateInternal(state).setController(ctrl);
      mapViewStateInternal(state).setCameraPositionChangeListener(camera => {
        setVisualTilt(camera.tilt);
        setVisualBearing(camera.bearing);
        setCameraTick(tick => tick + 1);
      });
      setController(ctrl);
      // Overlays without a screen position yet (before the first frame) are
      // drawn on the re-render this triggers.
      ctrl.holder.map.once('rendercomplete', () => setCameraTick(tick => tick + 1));

      ctrl.setCameraMoveStartListener((camera: MapCameraPosition) => {
        setVisualTilt(camera.tilt);
        setVisualBearing(camera.bearing);
        mapViewStateInternal(state).updateCameraPosition(camera);
        onCameraMoveStartRef.current?.(camera);
      });
      ctrl.setCameraMoveListener((camera: MapCameraPosition) => {
        setVisualTilt(camera.tilt);
        setVisualBearing(camera.bearing);
        mapViewStateInternal(state).updateCameraPosition(camera);
        onCameraMoveRef.current?.(camera);
        setCameraTick(tick => tick + 1);
      });
      ctrl.setCameraMoveEndListener((camera: MapCameraPosition) => {
        setVisualTilt(camera.tilt);
        setVisualBearing(camera.bearing);
        mapViewStateInternal(state).updateCameraPosition(camera);
        onCameraMoveEndRef.current?.(camera);
        setCameraTick(tick => tick + 1);
      });
      ctrl.setMapClickListener((point: GeoPoint) => onMapClickRef.current?.(point));
      ctrl.setMapLongClickListener((point: GeoPoint) => onMapLongClickRef.current?.(point));
      ctrl.setMapInitializedListener(() => {
          // 地図が出来た時点の実カメラ（visibleRegion 込み）を state へ流し込む。
          // これで `mapViewState.cameraPosition` が最初から権威ある値になり、
          // 拡張モジュールが `cameraPosition.visibleRegion.bounds` を初回から読める。
          const initial = typedControllerRef.current?.getCameraPosition() ?? null;
          if (initial) mapViewStateInternal(state).updateCameraPosition(initial);
          setIsLoaded(true);
          onMapLoadedRef.current?.(state);
        });

      const registry = scope.buildRegistry();
      for (const overlay of registry.getAll()) {
        bridgeUnsubs.current.push(overlay.subscribe(data => {
          overlay.render(data, ctrl).catch(console.error);
        }));
      }

      bridgeUnsubs.current.push(scope.bubbleCollector.subscribe(entries => {
        setBubbleEntries(Array.from(entries.values()));
      }));

      ctrl.setMarkerAnimationOverlayHost(scope.markerAnimationStore.start);
      bridgeUnsubs.current.push(() => ctrl.setMarkerAnimationOverlayHost(null));
      bridgeUnsubs.current.push(scope.markerAnimationStore.subscribe(setAnimationEntries));

      const capable = ctrl as unknown as Record<string, (state: never) => unknown>;
      const setupUpdateHandler = <S extends { id: string }>(
        collector: OverlayCollector<S>,
        hasMethod: string,
        updateMethod: string,
        onUpdated?: () => void,
      ) => {
        collector.setUpdateHandler(nextState => {
          if ((capable[hasMethod] as (value: S) => boolean)?.(nextState)) {
            void (capable[updateMethod] as (value: S) => Promise<void>)?.(nextState);
            onUpdated?.();
          }
        });
        bridgeUnsubs.current.push(() => collector.setUpdateHandler(null));
      };

      setupUpdateHandler(scope.markerCollector, 'hasMarker', 'updateMarker', () => {
        setCameraTick(tick => tick + 1);
      });
      setupUpdateHandler(scope.circleCollector, 'hasCircle', 'updateCircle');
      setupUpdateHandler(scope.polylineCollector, 'hasPolyline', 'updatePolyline');
      setupUpdateHandler(scope.polygonCollector, 'hasPolygon', 'updatePolygon');
      setupUpdateHandler(scope.groundImageCollector, 'hasGroundImage', 'updateGroundImage');
      setupUpdateHandler(scope.rasterLayerCollector, 'hasRasterLayer', 'updateRasterLayer');
      setIsReady(true);
    }).catch((reason: unknown) => {
      if (cancelled) return;
      const error = reason instanceof Error ? reason : new Error(String(reason));
      console.error('Failed to initialize OpenLayers:', error);
      onErrorRef.current?.(error);
    });

    return () => {
      cancelled = true;
      outerContainer?.querySelectorAll<HTMLElement>('.ol-control').forEach(control => control.remove());
      mapViewStateInternal(state).setCameraPositionChangeListener(null);
      mapViewStateInternal(state).setController(null);
      typedControllerRef.current = null;
      bridgeUnsubs.current.forEach(unsubscribe => unsubscribe());
      bridgeUnsubs.current = [];
      provider.destroy();
    };
  }, [
    markerTilingOptions,
    maxZoom,
    minZoom,
    restrictBounds,
    options,
    provider,
    scope,
    state,
    // Design changes are applied live via the controller (see the state's
    // `mapDesignType` setter), so they must not recreate the map.
  ]);

  useMapUISettings(state, controller);
  usePolylineTilingOptions(controller, polylineTilingOptions);
  useCircleTilingOptions(controller, circleTilingOptions);
  // マップ生成時 config だけでなく、prop の変化にも追随させる（android-sdk 相当）。
  useCameraRestriction(controller, { cameraRestriction, restrictBounds, minZoom, maxZoom });


  // マーカー描画 capability をこのマップのサービスレジストリへ登録する。
  // marker-clustering などの拡張がここから解決する
  // （android-sdk の *MapView.kt / ios-sdk の *MapView.swift が
  //  MarkerRenderingSupportKey を put するのと同じ位置づけ）。
  useMarkerRenderingSupport(state, scope, controller);

  return (
    <MapContext.Provider value={createMapContextValue({ controller, isReady, isLoaded, state })}>
      <div ref={outerContainerRef} style={{ position: 'relative', width: '100%', height: '100%', overflow: 'hidden', ...containerStyle }}>
        <div ref={containerRef} className={className} style={mapPlaneStyle} />
        {controller && <OpenLayersTiltMarkerCanvas controller={controller} active={usesBillboards} />}
        {controller && (
          <div style={{ position: 'absolute', inset: 0, zIndex: 750, pointerEvents: 'none', overflow: 'hidden' }}>
            <MapAttributionOverlay
              scope={scope}
              camera={state.cameraPosition}
              designAttributionRules={state.mapDesignType.attributionRules}
            />
          </div>
        )}
        {animationEntries.length > 0 && controller && (
          <div style={{ position: 'absolute', inset: 0, zIndex: 650, pointerEvents: 'none' }}>
            <MarkerAnimationLayer
              entries={animationEntries}
              resolveScreenOffset={entry => controller.holder.toScreenOffset(entry.state.position)}
            />
          </div>
        )}
        {bubbleEntries.length > 0 && controller && (
          <div style={{ position: 'absolute', inset: 0, zIndex: 750, pointerEvents: 'none', overflow: 'hidden' }}>
            {bubbleEntries.map(entry => {
              const positionOffset = controller.holder.toScreenOffset(entry.positionProvider());
              // Null before OpenLayers' first frame: the bubble is drawn on the
              // re-render that the first 'rendercomplete' triggers (see below).
              if (!positionOffset) return null;
              const icon = entry.icon;
              const iconPixelSize = markerIconExtentPx(icon);
              return (
                <InfoBubbleOverlay
                  key={entry.id}
                  positionOffset={positionOffset}
                  iconSize={iconPixelSize}
                  iconOffset={icon ? icon.anchor : { x: 0.5, y: 0.5 }}
                  infoAnchorOffset={icon ? icon.infoAnchor : { x: 0.5, y: 0.5 }}
                  tailOffset={entry.tailOffset}
                  style={{ pointerEvents: 'auto' }}
                >
                  {entry.content as ReactNode}
                </InfoBubbleOverlay>
              );
            })}
          </div>
        )}
      </div>
      <MapServiceRegistryProvider registry={state.serviceRegistry}>
        <MapViewScopeProvider scope={scope}>{children}</MapViewScopeProvider>
      </MapServiceRegistryProvider>
    </MapContext.Provider>
  );
}
