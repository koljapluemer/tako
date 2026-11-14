// The screenshots `just shots` takes. Each `run` is evaluated in the page with the API from viewer/src/dev/shots.ts,
// so it can only use what it is given and browser globals: no imports, no variables from this file.
// Poses are in the headset's tracking space: metres above the floor, -z ahead, angles in degrees.
// The building is the first sample, which the app opens on a fresh profile; `s.open(file)` picks another.

export const SIZE = { width: 1600, height: 1000 };

export const SHOTS = [
  {
    name: 'walkthrough',
    about: 'Standing in the building, both controllers in view, the wrist panel on the left.',
    run: async (s) => {
      await s.enter();
      await s.openView();
      s.pose('head', { pos: [0, 1.65, 0], pitch: -10 });
      s.pose('left', { pos: [-0.22, 1.32, -0.42], pitch: 15, yaw: 10 });
      s.pose('right', { pos: [0.24, 1.3, -0.42], pitch: 15, yaw: -10 });
    },
  },
  {
    name: 'wrist-panel',
    about: 'The wrist panel read like a watch: the agent\'s reply, the compass, revisions, tool, highlighting and agent.',
    run: async (s) => {
      await s.enter();
      await s.openView();
      s.notify('Done: widened the window to 1.6 m and kept it centred on the wall.', 'done');
      s.fov(45);
      s.pose('left', { pos: [0, 1.3, -0.28] });
      s.pose('right', { pos: [0.22, 1.15, -0.3], pitch: 25, yaw: 35 });
      s.pose('head', { pos: [0, 1.62, 0.05] });
      await s.sleep(200);
      await s.aim('head', s.where().panel);
    },
  },
  {
    name: 'wrist-panel-working',
    about: 'The agent at work (blue bar) while the compass points to the latest change and gives its distance.',
    run: async (s) => {
      await s.enter();
      await s.openView();
      const hit = s.gaze();
      if (!hit) throw new Error('nothing ahead to change');
      await s.tool('move_elements', { elements: [`#${hit.id}`], x: 0, y: 0, z: 0.3, title: 'Raise the wall ahead' });
      await s.until(() => s.where().change, 'the change');
      s.notify('Checking the headroom under the raised wall…', 'working');
      // Turned away from the change, so the needle has somewhere to point.
      s.xr.turn(Math.PI * 0.6);
      s.fov(45);
      s.pose('left', { pos: [0, 1.3, -0.28] });
      s.pose('right', { pos: [0.22, 1.15, -0.3], pitch: 25, yaw: 35 });
      s.pose('head', { pos: [0, 1.62, 0.05] });
      await s.sleep(300);
      await s.aim('head', s.where().panel);
    },
  },
  {
    name: 'teleport-arc',
    about: 'Right stick forward: the teleport arc, its landing marker and the direction the user will face.',
    run: async (s) => {
      await s.enter();
      await s.openView();
      s.pose('head', { pos: [0, 1.65, 0], pitch: -20 });
      s.pose('left', { pos: [-0.3, 1.0, -0.2], pitch: 20 });
      s.pose('right', { pos: [0.2, 1.25, -0.3] });
      s.stick('right', 0, -1);
      await s.aimLanding('right', 2.5, 6);
      await s.sleep(300);
    },
  },
  {
    name: 'station-placement',
    about: 'Left stick forward: the straight ray that puts the mini model\'s table on the floor.',
    run: async (s) => {
      await s.enter();
      await s.openView();
      s.pose('head', { pos: [0, 1.65, 0], pitch: -30 });
      s.pose('left', { pos: [-0.3, 1.15, -0.3] });
      s.pose('right', { pos: [0.3, 1.0, -0.2], pitch: 20 });
      s.stick('left', 0, -1);
      await s.aimLanding('left', 1.2, 2.5);
      await s.sleep(300);
    },
  },
  {
    name: 'station',
    about: 'The station: the mini model on its table, the lip with its controls, and the revision cards behind.',
    run: async (s) => {
      await s.enter();
      await s.openView();
      await s.placeStation(1.4);
      s.fov(55);
      s.pose('head', { pos: [0, 1.7, 0.35] });
      s.pose('left', { pos: [-0.3, 1.0, -0.2], pitch: 20 });
      s.pose('right', { pos: [0.3, 1.0, -0.2], pitch: 20 });
      const { table } = s.where();
      await s.aim('head', [table[0], table[1] + 1.0, table[2]]);
    },
  },
  {
    name: 'mini-model-pins',
    about: 'Close up on the mini model, the right ray on one of its navigation pins.',
    run: async (s) => {
      await s.enter();
      await s.openView();
      await s.placeStation(1.3);
      s.fov(50);
      s.pose('head', { pos: [0, 1.55, -0.15] });
      const { table } = s.where();
      await s.aim('head', [table[0], table[1] + 1.0, table[2]]);
      s.pose('left', { pos: [-0.3, 1.0, -0.2], pitch: 20 });
      s.pose('right', { pos: [0.2, 1.2, -0.35] });
      const { pins } = s.where();
      if (!pins.length) throw new Error('the mini model shows no pins');
      // The pin nearest the table's centre: the one most likely to be on screen.
      const near = (p) => Math.hypot(p[0] - table[0], p[2] - table[2]);
      await s.aim('right', pins.sort((a, b) => near(a) - near(b))[0]);
    },
  },
  {
    name: 'mini-model-xray',
    about: 'The lip\'s opacity slider pulled down: the inside of the building shows through the mini model.',
    run: async (s) => {
      await s.enter();
      await s.openView();
      await s.placeStation(1.3);
      s.opacity(0.25);
      s.fov(50);
      s.pose('head', { pos: [0, 1.6, -0.1] });
      const { lip, table } = s.where();
      await s.aim('head', [table[0], (lip[1] + table[1] + 1.0) / 2, table[2]]);
      s.pose('left', { pos: [-0.3, 1.0, -0.2], pitch: 20 });
      s.pose('right', { pos: [0.2, 1.2, -0.25] });
      await s.aim('right', lip);
    },
  },
  {
    name: 'revision-cards',
    about: 'The cards behind the station after two edits: press one to step between revisions in place.',
    run: async (s) => {
      await s.enter();
      await s.openView();
      const hit = s.gaze();
      if (!hit) throw new Error('nothing ahead to change');
      await s.tool('move_elements', { elements: [`#${hit.id}`], x: 0, y: 0, z: 0.3, title: 'Raise the wall ahead' });
      await s.tool('move_elements', { elements: [`#${hit.id}`], x: 0, y: 0, z: -0.15, title: 'Lower it halfway back' });
      await s.placeStation(1.3);
      s.fov(55);
      s.pose('head', { pos: [0, 1.65, 0.2] });
      s.pose('left', { pos: [-0.3, 1.0, -0.2], pitch: 20 });
      s.pose('right', { pos: [0.2, 1.25, -0.2] });
      const { cards } = s.where();
      const middle = Math.floor(cards.length / 2);
      await s.aim('head', cards[middle]);
      await s.aim('right', cards[Math.max(0, middle - 1)]);
    },
  },
  {
    name: 'change-highlight',
    about: 'After an agent edit: what it removed, as a see-through red ghost.',
    run: async (s) => {
      await s.enter();
      const hit = s.gaze();
      if (!hit) throw new Error('nothing ahead to change');
      await s.tool('delete_elements', { elements: [`#${hit.id}`], confirmation_token: 'shot', title: 'Remove it' });
      await s.until(() => s.where().change, 'the change');
      s.pose('head', { pos: [0, 1.65, 0.3] });
      s.pose('left', { pos: [-0.3, 1.0, -0.2], pitch: 20 });
      s.pose('right', { pos: [0.3, 1.0, -0.2], pitch: 20 });
      await s.aim('head', s.where().change);
    },
  },
  {
    name: 'spray-paint',
    about: 'The spray can on the right controller, and paint marking up the building for the agent.',
    run: async (s) => {
      await s.enter();
      await s.openView();
      s.panel('spray');
      s.pose('head', { pos: [0, 1.65, 0.3], pitch: -5 });
      s.pose('left', { pos: [-0.3, 1.0, -0.2], pitch: 20 });
      s.pose('right', { pos: [0.2, 1.45, -0.1] });
      const target = s.gaze();
      if (!target) throw new Error('nothing ahead to paint');
      const [x, y, z] = target.point;
      const [cx, , cz] = s.ahead(1, 0, 0);
      const [rx, , rz] = s.ahead(1, 0, 1);
      const at = (u, v) => [x + (rx - cx) * u, y + v, z + (rz - cz) * u];
      // A circle, then an arrow pointing into it: each stroke gets its own colour.
      const strokes = [
        Array.from({ length: 50 }, (_, i) => [Math.cos(i / 7.5) * 0.45, Math.sin(i / 7.5) * 0.45]),
        Array.from({ length: 16 }, (_, i) => [-1.4 + i * 0.05, -0.6 + i * 0.03]),
      ];
      for (const stroke of strokes) {
        await s.aim('right', at(...stroke[0]));
        s.button('right', 'trigger', 1);
        for (const [u, v] of stroke) {
          await s.aim('right', at(u, v));
          await s.sleep(80);
        }
        s.button('right', 'trigger', 0);
        await s.sleep(400);
      }
      await s.aim('right', at(0.9, -0.5));
    },
  },
  {
    name: 'return-hold',
    about: 'Holding X on the left controller: the ring fills, then the user is taken back to the start.',
    run: async (s) => {
      await s.enter();
      await s.openView();
      s.pose('head', { pos: [0, 1.65, 0], pitch: -10 });
      s.pose('left', { pos: [-0.15, 1.3, -0.35], pitch: 20, yaw: 20 });
      s.pose('right', { pos: [0.3, 1.0, -0.2], pitch: 20 });
      s.button('left', 'x-button', 1);
      // The ring takes 0.8 s to fill; the runner waits 0.3 s more before the screenshot.
      await s.sleep(150);
    },
  },
];
