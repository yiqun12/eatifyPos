import React, { useRef, useEffect } from 'react';

let earthFlyLine = null;
let worldGeoJson = null;

try {
  earthFlyLine = require('earth-flyline').default;
  worldGeoJson = require('../data/world.json');
} catch (error) {
  console.log('earth-flyline or world.json not found:', error);
}

const showFallbackEarth = (host) => {
  if (!host) return;
  host.innerHTML = `
    <div style="
      width: 300px;
      height: 300px;
      border-radius: 50%;
      background: linear-gradient(45deg, #E3F2FD, #BBDEFB);
      display: flex;
      align-items: center;
      justify-content: center;
      color: #424242;
      font-size: 14px;
      text-align: center;
      margin: 0 auto;
      box-shadow: 0 20px 40px rgba(0,0,0,0.1);
      animation: rotate 20s linear infinite;
    ">
      <div>
        <div style="font-size: 24px; margin-bottom: 10px;">🌍</div>
        <div>3D Globe</div>
      </div>
    </div>
    <style>
      @keyframes rotate {
        from { transform: rotate(0deg); }
        to { transform: rotate(360deg); }
      }
    </style>
  `;
};

const createChart = (host) => {
  if (worldGeoJson) earthFlyLine.registerMap('world', worldGeoJson);
  return earthFlyLine.init({
    dom: host,
    map: worldGeoJson ? "world" : undefined,
    autoRotate: true,
    rotateSpeed: 0.01,
    mode: "3d",
    limitFps: false,
    config: {
      R: 120,
      stopRotateByHover: false,
      bgStyle: { color: "#000000", opacity: 0 },
      earth: { color: "#0F172A" },
      mapStyle: { areaColor: "#F97316", lineColor: "#EA580C" },
      spriteStyle: { color: "#FFA726", show: true, size: 1.5 },
      enableZoom: false,
      pathStyle: { color: "#FFA726" },
      flyLineStyle: { color: "#FFA726" },
    }
  });
};

const addMarkers = async (chart) => {
  // The library registers each ripple in a global tween group with infinite repeats.
  // Let that tween finish immediately and drive the pulses from this globe's frames.
  const style = { color: '#00FF00', size: 10, opacity: 1, repeat: 0, duration: 0 };
  await chart.addData('point', [
    { id: 1, lon: -74.0060, lat: 40.7128, style, name: 'New York' },
    { id: 2, lon: -71.0589, lat: 42.3601, style, name: 'Boston' },
    { id: 3, lon: -122.4194, lat: 37.7749, style, name: 'San Francisco' },
  ]);
  const ripples = [];
  chart.scene.traverse(mesh => {
    if (mesh.name === 'scatter') ripples.push(mesh);
  });
  return ripples;
};

const resizeChart = (chart, rect) => {
  if (chart.style.width === rect.width && chart.style.height === rect.height) return;
  chart.style = rect;
  // Keep the orthographic camera's vertical span when the container changes shape.
  const { camera, renderer } = chart;
  const halfWidth = camera.top * rect.width / rect.height;
  camera.left = -halfWidth;
  camera.right = halfWidth;
  camera.updateProjectionMatrix();
  renderer.setSize(rect.width, rect.height);
};

const disposeChart = (chart) => {
  // earth-flyline 1.5.9 queues () => this.animate() even after destroy().
  // Stop that chain for this instance only. destroy() handles geometry/materials.
  chart.animate = () => {};
  chart.controls.dispose?.();
  chart.scene.traverse(mesh => mesh.material?.map?.dispose());
  chart.destroy();
  chart.renderer.dispose();
  chart.renderer.forceContextLoss();
};

const NetworkSphere = () => {
  const containerRef = useRef(null);

  useEffect(() => {
    const container = containerRef.current;
    // Keep the library's DOM listeners on a disposable child, even on effect replay.
    const host = document.createElement('div');
    host.style.cssText = 'position:absolute;inset:0';
    container.appendChild(host);
    let chart;
    let markerTimer;
    let inView = false;
    let active = false;
    let paused = false;
    let failed = false;

    const sync = () => {
      const rect = host.getBoundingClientRect();
      active = inView && !document.hidden && rect.width > 0 && rect.height > 0;
      if (!active || failed) return;
      if (!chart) {
        try {
          chart = createChart(host);
        } catch (error) {
          console.warn('Globe unavailable, using fallback', error);
          failed = true;
          showFallbackEarth(host);
          return;
        }
        const animate = chart.animate.bind(chart);
        let ripples = [];
        chart.animate = () => {
          // Resume only if the previously scheduled frame actually stopped.
          paused = !active;
          if (paused) return;
          const phase = (performance.now() % 2000) / 2000;
          for (const mesh of ripples) {
            mesh.scale.setScalar(15 + 20 * phase);
            mesh.material.opacity = 1 - Math.abs(2 * phase - 1);
          }
          animate();
        };
        markerTimer = setTimeout(async () => {
          try {
            ripples = await addMarkers(chart);
          } catch (error) {
            console.error('Error adding city markers:', error);
          }
        }, 1000);
      }
      resizeChart(chart, rect);
      if (paused) chart.animate();
    };

    const resize = new ResizeObserver(sync);
    const intersection = new IntersectionObserver(([entry]) => {
      inView = entry.isIntersecting;
      sync();
    });
    resize.observe(host);
    intersection.observe(host);
    document.addEventListener('visibilitychange', sync);
    return () => {
      resize.disconnect();
      intersection.disconnect();
      document.removeEventListener('visibilitychange', sync);
      clearTimeout(markerTimer);
      if (chart) disposeChart(chart);
      host.remove();
    };
  }, []);

  return (
    <div className="w-full h-full min-h-[400px] flex items-center justify-center">
      <div
        ref={containerRef}
        className="relative w-full h-full"
        style={{ minHeight: '300px', minWidth: '300px' }}
      />
    </div>
  );
};

export default NetworkSphere;
