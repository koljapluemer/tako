import * as THREE from 'three';
import {
  changeRevision, exportModel, importProject, jumpToRevision, listProjects, listRevisions, loadNavigation, openProject,
  executeCommand, modelEvents, onModelEvent, queryDocument, reviseEdit, warmScripts, type LoadedModel, type OpenedDocument,
} from './model';
import type { DocumentSummary } from './worker-protocol';
import { connectAgent } from './agent-client';
import { ClaudeCliBackend } from './agent/backend';
import { OpenAIBackend } from './agent/openai-backend';
import { AgentSwitch } from './agent/switch';
import { createToolRunner } from './agent/tool-runner';
import { createTrace } from './agent/trace';
import { VoiceAgent } from './voice-agent';
import { fetchSample, SAMPLES, type Sample } from './samples';
import { ModelCache, type VersionSource } from './versions';
import { XRWalk } from './xr/session';
import { ChangeHighlight, isChangeMaterial } from './change-highlight';

// The flat page only shows status and the Enter VR button; everything 3D happens in the headset.
const statusEl = document.getElementById('status')!;
statusEl.hidden = false;
const setStatus = (msg: string) => (statusEl.textContent = msg);

// --- three.js setup -------------------------------------------------------
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(window.devicePixelRatio);
// Hidden by the page's CSS: WebXR renders through it, but nothing is drawn outside VR.
document.body.appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x1e1f22);

const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 5000);

scene.add(new THREE.HemisphereLight(0xffffff, 0x444444, 1.5));
const sun = new THREE.DirectionalLight(0xffffff, 1.5);
sun.position.set(50, 100, 30);
scene.add(sun);

const xr = new XRWalk(renderer, scene, camera);
xr.onChanges = (mode) => changes.setMode(mode);

renderer.setAnimationLoop(() => {
  if (!xr.presenting) return;
  changes.update(current);
  xr.update();
  renderer.render(scene, camera);
});

// --- live reload + change highlighting ------------------------------------
type ModelChange = { rev: number; summary: string; changed: number[] } | null;

const changes = new ChangeHighlight();
scene.add(changes.ghosts);
let current: LoadedModel | null = null;
let activeDocument: DocumentSummary | null = null;
let loading = Promise.resolve();

function disposeModel(model: LoadedModel) {
  const { group, collision, nav } = model;
  const mats = new Set<THREE.Material>();
  group.traverse((o) => {
    if (o instanceof THREE.Mesh) {
      o.geometry.dispose();
      mats.add(o.material as THREE.Material);
      if (o.userData.baseMaterial) mats.add(o.userData.baseMaterial as THREE.Material);
    }
  });
  mats.forEach((m) => !isChangeMaterial(m) && m.dispose());
  for (const { mesh } of model.changes.ghosts) mesh.geometry.dispose();
  collision.dispose();
  nav?.dispose();
}

const modelCache = new ModelCache(disposeModel);

async function addNavigation(model: LoadedModel) {
  await loadNavigation(model).catch(console.warn);
  if (current === model) xr.setNavigation(model);
  else if (!modelCache.holds(model)) {
    model.nav?.dispose();
    model.nav = null;
  }
}

function show(opened: Promise<OpenedDocument>, change: ModelChange, refocus: boolean) {
  // Serialise loads so rapid edits don't race.
  loading = loading.then(async () => {
    setStatus(change ? `Loading rev ${change.rev}…` : 'Loading…');
    try {
      const { model, document } = await opened;
      await xr.swap(() => {
        const previous = current;
        scene.add(model.group);
        model.group.updateMatrixWorld(true);
        current = model;
        activeDocument = document;
        exportButton.disabled = false;
        xr.setModel(model, refocus);
        if (previous) {
          scene.remove(previous.group);
          if (!modelCache.holds(previous)) disposeModel(previous);
        }
      });
      modelCache.put(document.id, document.revision, model, model);
      // Every revision shows its own changes; only a new edit points the user at them.
      changes.show(model);
      const box = change ? changes.latestBounds() : null;
      if (box) xr.setChange(box);
      else if (!change) xr.clearChange();
      // Paint on anything an edit touched is stale; undo, revision jumps and new buildings make all of it stale.
      if (change) xr.spray.dropColorsTouching(change.changed);
      else xr.spray.clear();
      const summary = change && change.summary.length > 140 ? `${change.summary.slice(0, 140)}…` : change?.summary;
      const label = change && change.rev > 0 ? `rev ${change.rev}: ${summary}` : `${document.name}: ${model.group.children.length} draw groups`;
      setStatus(model.collision.hasFloor ? label : `${label}. No floor-class elements: VR relies on generated walkable areas`);
      void addNavigation(model);
    } catch (err) {
      console.error(err);
      setStatus(`Error: ${err instanceof Error ? err.message : String(err)}`);
    }
  });
}

function pickAlong(ray: THREE.Ray, model: LoadedModel) {
  const hit = model.collision.raycast(ray, camera.far);
  pickRay.ray.copy(ray);
  pickRay.far = hit ? hit.distance : camera.far;
  const door = pickRay.intersectObjects(model.doors.map((d) => d.mesh), false)[0];
  if (door) return { point: door.point, normal: door.face!.normal.clone(), expressID: door.object.userData.expressID as number };
  return hit && { point: hit.point, normal: hit.normal, expressID: hit.expressID };
}
const pickRay = new THREE.Raycaster();

// --- buildings --------------------------------------------------------------
let openingSample = false;

async function openSample(sample: Sample) {
  if (openingSample) return;
  openingSample = true;
  xr.notify(`Loading ${sample.name}…`, 'working');
  const opened = (async () => {
    const stored = (await listProjects()).some((p) => p.id === sample.file);
    if (stored) return openProject(sample.file, setStatus);
    return importProject(await fetchSample(sample, setStatus), setStatus);
  })();
  show(opened, null, true);
  const failed = await opened.then(() => false, () => true);
  await loading;
  if (failed) xr.notify(`Could not load ${sample.name}`, 'error');
  openingSample = false;
}

xr.setSamples(SAMPLES, (sample) => void openSample(sample));

// Projects live only in this browser's storage; downloading the IFC is the way to keep a copy.
const exportButton = document.getElementById('export') as HTMLButtonElement;
exportButton.hidden = false;
exportButton.addEventListener('click', async () => {
  if (!activeDocument) return;
  const exported = await exportModel();
  const url = URL.createObjectURL(new Blob([exported.data], { type: 'application/x-step' }));
  const link = Object.assign(document.createElement('a'), { href: url, download: exported.name });
  link.click();
  URL.revokeObjectURL(url);
});

// --- revision switching ------------------------------------------------------
// Latest wins: a selection made during a load replaces any waiting one, so rapid A/B doesn't queue up.
let wantedRevision: number | null = null;
let jumping = false;

async function performJump(target: number) {
  if (!activeDocument) return;
  const cached = modelCache.get(activeDocument.id, target);
  if (!cached) xr.notify('Loading revision…', 'working');
  const opened = jumpToRevision(activeDocument, target, cached, setStatus);
  show(opened, null, false);
  const failed = await opened.then(() => false, () => true);
  await loading;
  if (failed) xr.notify('Could not load that revision', 'error');
}

async function requestRevision(target: number) {
  wantedRevision = target;
  if (jumping) return;
  jumping = true;
  while (wantedRevision != null) {
    const next = wantedRevision;
    wantedRevision = null;
    if (next !== activeDocument?.revision) await performJump(next);
  }
  jumping = false;
}

const versions: VersionSource = {
  list: async () => (await listRevisions()).map(({ revision, title, createdAt, current: isCurrent }) => ({ id: revision, title, createdAt, current: isCurrent })),
  select: (version) => void requestRevision(version.id),
};
xr.setVersions(versions);

// The building edited most recently, or the first sample.
listProjects().then((projects) => {
  void openSample(SAMPLES.find((s) => s.file === projects[0]?.id) ?? SAMPLES[0]);
});

const agentWindow = window as Window & { __takoAgentDisconnect?: () => void };
agentWindow.__takoAgentDisconnect?.();
const runner = createToolRunner({
  document: () => activeDocument,
  query: queryDocument,
  execute: async (document, command, title) => {
    const executed = await executeCommand(document, command, setStatus, title);
    modelCache.dropAfter(document.id, executed.document.revision, current);
    return executed;
  },
  revision: (action, document) => changeRevision(action, document, setStatus),
  revise: async (document, edit) => {
    const revised = await reviseEdit(document, edit, setStatus);
    modelCache.dropAfter(document.id, revised.document.revision - 1, current);
    return revised;
  },
  changed: async (opened, summary, ids) => {
    show(Promise.resolve(opened), { rev: opened.document.revision, summary, changed: ids }, false);
    await loading;
  },
});
const connect = (port: number) => connectAgent({
  port, runner, modelEvents, onModelEvent, document: () => activeDocument, status: setStatus, warm: warmScripts,
});
// 47831 is a desktop Claude session; 47833 is the VR agent's own Claude.
const agent = connect(47831);
const vrAgent = connect(47833);
agentWindow.__takoAgentDisconnect = () => {
  agent.disconnect();
  vrAgent.disconnect();
};

const agentTrace = createTrace('page-agent');
onModelEvent((event) => agentTrace.write('model', event));
const backend = new AgentSwitch(new OpenAIBackend(runner, agentTrace), new ClaudeCliBackend());
// Claude's bridge warms Python when it connects; the in-page agent needs it as soon as there is a model to edit.
const warmWhenOpen = () => (activeDocument
  ? warmScripts().catch((error) => console.warn('warming scripted edits failed', error))
  : window.setTimeout(warmWhenOpen, 500));
warmWhenOpen();
xr.onAgent = (name) => backend.choose(name);
backend.onChange((row) => xr.setAgents(row));

xr.pickAt = (ray) => (current ? pickAlong(ray, current) : null);

const voice = new VoiceAgent(backend, (text, kind) => {
  setStatus(text);
  xr.notify(text, kind);
}, async () => {
  const pose = xr.interactionPose();
  if (!pose) return undefined;
  return await queryDocument({ method: 'interaction_context', params: { ...pose, paint: xr.spray.log.summary() } }) as string;
});
xr.onTalk = (talking) => (talking ? voice.startRecording() : voice.stopRecording());

if (import.meta.env.DEV) {
  // Test hook: lets browser automation read renderer stats and drive the session.
  Object.assign(window, { __tako: { renderer, scene, camera, xr, current: () => current, document: () => activeDocument, tool: runner.call, agent: backend, voice, spray: xr.spray } });
}
