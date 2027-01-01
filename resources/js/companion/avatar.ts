import { VRMLoaderPlugin, VRMUtils, type VRM } from '@pixiv/three-vrm';
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

export type Face = {
    smile: number;
    frown: number;
    lift: number;
    worry: number;
    joy: number;
    wide: number;
    sad: number;
    blink: number;
};

export type Motion = {
    state: 'idle' | 'listening' | 'thinking' | 'speaking';
    face: Face | null;
    audio: AnalyserNode | null;
};

const damp = THREE.MathUtils.damp;
const clamp = THREE.MathUtils.clamp;

// Follow the energy and spectral shape of the actual playback, including pauses.
const wave = new Float32Array(1024);
const spectrum = new Uint8Array(512);

function mouth(analyser: AnalyserNode) {
    analyser.getFloatTimeDomainData(wave);
    analyser.getByteFrequencyData(spectrum);
    let total = 0;
    for (const sample of wave) total += sample * sample;
    const volume = clamp((Math.sqrt(total / wave.length) - 0.008) * 8, 0, 1);
    const binHz = analyser.context.sampleRate / analyser.fftSize;
    function band(low: number, high: number) {
        let sum = 0;
        for (let i = Math.ceil(low / binHz); i < high / binHz; i++) {
            sum += (spectrum[i] ?? 0) ** 2;
        }
        return Math.sqrt(sum / (high - low));
    }
    const low = band(220, 550);
    const mid = band(550, 1150);
    const high = band(1150, 3100);
    const bright = high / (mid + high + 1);
    const open = mid / (mid + low + 1);
    return {
        aa: volume * open * (1 - bright) * 1.35,
        oh: volume * (1 - open) * (1 - bright) * 1.1,
        ou: volume * (1 - open) * (1 - bright) * 0.3,
        ee: volume * bright * (1 - open),
        ih: volume * bright * open,
    };
}

function animate(vrm: VRM) {
    const bone = vrm.humanoid.getNormalizedBoneNode.bind(vrm.humanoid);
    const expressions = vrm.expressionManager!;
    for (const side of ['left', 'right'] as const) {
        const sign = side === 'left' ? 1 : -1;
        bone(`${side}UpperArm`)!.rotation.z = -sign * 1.42;
        bone(`${side}LowerArm`)!.rotation.y = sign * 0.36;
    }
    // Resolve the arm constraints once, then animate only the face.
    vrm.update(0);

    let current: Face | null = null;
    let elapsed = 0;
    return (motion: Motion, dt: number) => {
        if (motion.face !== current) {
            current = motion.face;
            elapsed = 0;
        }
        elapsed += dt;
        const { state, face, audio } = motion;
        const shapes = state === 'speaking' && audio ? mouth(audio) : null;
        function blend(name: string, target: number, speed: number) {
            expressions.setValue(name, damp(expressions.getValue(name) ?? 0, target, speed, dt));
        }
        for (const vowel of ['aa', 'ee', 'oh', 'ou', 'ih'] as const) {
            blend(vowel, shapes?.[vowel] ?? 0, 24);
        }
        blend('browConcern', face?.worry ?? 0, 7);
        blend('browSurprise', face?.lift ?? 0, 7);
        blend('eyeJoy', face?.joy ?? 0, 7);
        blend('eyeConcern', face?.sad ?? 0, 7);
        blend('eyeSurprise', face?.wide ?? 0, 7);
        blend('smile', face?.smile ?? 0, 7);
        blend('frown', face?.frown ?? 0, 7);
        const blink = clamp((elapsed - 0.25) / 0.2, 0, 1);
        expressions.setValue('blink', (face?.blink ?? 0) * Math.sin(blink * Math.PI));
        expressions.update();
    };
}

export async function mountAvatar(canvas: HTMLCanvasElement, motion: Motion) {
    const loader = new GLTFLoader();
    loader.register((parser) => new VRMLoaderPlugin(parser));
    // pixiv Inc. (2022), VRM1_Constraint_Twist_Sample, VRM Public License 1.0.
    // This copy uses smaller textures and separate eye, brow and lip controls.
    const gltf = await loader.loadAsync('/yuna.vrm?v=2');
    const vrm = gltf.userData.vrm as VRM;
    if (!canvas.isConnected) {
        VRMUtils.deepDispose(vrm.scene);
        return;
    }
    VRMUtils.removeUnnecessaryVertices(vrm.scene);
    VRMUtils.combineSkeletons(vrm.scene);
    VRMUtils.combineMorphs(vrm);
    const renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true, powerPreference: 'low-power' });
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(30, 1, 0.05, 5);
    const key = new THREE.DirectionalLight(0xffefe8, 1.1);
    key.position.set(1, 2, 3);
    const rim = new THREE.DirectionalLight(0xffb078, 1.7);
    rim.position.set(-2, 1, -2);
    scene.add(vrm.scene, new THREE.HemisphereLight(0xfff4ff, 0xffd0cb, 1.45), key, rim);
    const update = animate(vrm);
    const eyes = vrm.humanoid.getNormalizedBoneNode('leftEye')!.getWorldPosition(new THREE.Vector3());
    let needsRender = true;
    function resize() {
        const { clientWidth: width, clientHeight: height } = canvas;
        if (!width || !height) return;
        camera.aspect = width / height;
        const span = Math.max(0.78, 0.435 / camera.aspect);
        const distance = span / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)));
        camera.position.set(0, eyes.y - span * 0.16, distance + eyes.z);
        camera.updateProjectionMatrix();
        renderer.setPixelRatio(Math.min(devicePixelRatio, 1.6, Math.sqrt(1800000 / (width * height))));
        renderer.setSize(width, height, false);
        needsRender = true;
    }
    const observer = new ResizeObserver(resize);
    observer.observe(canvas);
    const redraw = () => { needsRender = true; };
    canvas.addEventListener('webglcontextrestored', redraw);
    document.addEventListener('visibilitychange', redraw);
    resize();
    let lastFrame = 0;
    let lastMotion = 0;
    let lastFace: Face | null = null;
    const interval = window.matchMedia('(pointer: coarse)').matches ? 1000 / 30 : 1000 / 60;
    renderer.setAnimationLoop((time) => {
        if (document.hidden || time - lastFrame < interval - 0.5) return;
        // Once the face has settled, keep the last frame while inference runs.
        if (motion.face !== lastFace || motion.audio) {
            lastFace = motion.face;
            lastMotion = time;
        }
        if (!needsRender && time - lastMotion > 1200) return;
        needsRender = false;
        update(motion, Math.min(0.06, (time - lastFrame) / 1000));
        renderer.render(scene, camera);
        lastFrame = time;
    });
    return () => {
        observer.disconnect();
        canvas.removeEventListener('webglcontextrestored', redraw);
        document.removeEventListener('visibilitychange', redraw);
        renderer.setAnimationLoop(null);
        VRMUtils.deepDispose(vrm.scene);
        renderer.dispose();
    };
}
