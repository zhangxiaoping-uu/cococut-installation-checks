// Offline smoke test. Uses only synthetic copy, local artwork and the bundled renderer.
// Set CHART_VIDEO_FFMPEG / CHART_VIDEO_CHROME when not discoverable.
import { mkdtemp, mkdir, symlink, rm, copyFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { referenceMotion } from '../products/packaging/host/reference-motion.mjs';
import {
  planSegments,
  beginSegmentJob,
  settleSegmentJob,
} from '../products/packaging/runtime/electron/progressive-project.mjs';
import {
  commitProductionPlan,
  runProductionPlan,
} from '../products/packaging/runtime/electron/production-plan.mjs';
import { productionScene } from '../products/packaging/runtime/electron/production-scene.mjs';

const root = await mkdtemp(join(tmpdir(), 'cococut-quote-'));
const resources = join(root, 'resources');
const ctx = {
  resources,
  ffmpeg: process.env.CHART_VIDEO_FFMPEG || 'ffmpeg',
  chartChrome: process.env.CHART_VIDEO_CHROME,
};
const signal = new AbortController().signal;
const skill = fileURLToPath(new URL('../resources/packaging/reference-motion/', import.meta.url));
try {
  await mkdir(join(resources, 'bin'), { recursive: true });
  await symlink(process.execPath, join(resources, 'bin', process.platform === 'win32' ? 'node.exe' : 'node'));
  await symlink(skill, join(resources, 'reference-motion'), 'junction');
  const art = sharp(join(skill, 'editorial.png'));
  const { width: atlasWidth, height: atlasHeight } = await art.metadata();
  await art
    .extract({ left: 0, top: 0, width: Math.floor(atlasWidth / 4), height: Math.floor(atlasHeight / 4) })
    .png()
    .toFile(join(root, 'example.png'));
  for (const [name, width, height, region, input] of [
    [
      'notice',
      720,
      1280,
      '整屏',
      { type: '文件', templateId: 16, content: '图书馆本周起延长开放时间。', emphasis: ['延长开放时间'] },
    ],
    [
      'quote',
      1280,
      720,
      '局部',
      { type: '引言', templateId: 13, content: '每一次阅读，都给生活多开一扇窗。', textOnly: true },
    ],
    [
      'comments',
      720,
      1280,
      '局部',
      {
        type: '评价',
        templateId: 15,
        content: '周末多了个好去处。',
        related: [{ content: '灯光很舒服。' }, { content: '新座位很宽敞。' }],
      },
    ],
    [
      'news',
      1280,
      720,
      '局部',
      {
        type: '新闻',
        templateId: 8,
        content: '周末阅读活动开幕。',
        related: [{ content: '社区图书馆增设夜间阅读区。' }],
        imageId: 'art',
        requireImage: true,
      },
    ],
  ]) {
    const spec = { width, height, fps: 24 };
    const task = {
      id: name,
      source: { ...spec, id: 'source', duration: 3 },
      composition: { revision: 1, outputSpec: spec },
      revision: 1,
      agent: { draftWorkflow: 2 },
      transcript: [],
      clips: [],
      captions: [],
      progressive: { jobs: {}, edits: {}, layouts: {} },
      supportingMaterials: [{ kind: 'image', media: { id: 'art' }, workspaceFile: 'example.png' }],
    };
    const args = { ...input, action: 'render', region };
    const inspect = await referenceMotion(
      task,
      ctx,
      root,
      {
        action: 'inspect',
        type: input.type,
        region,
        imageId: input.imageId,
        requireImage: input.requireImage,
      },
      signal,
    );
    assert.ok(inspect.candidates.some((t) => t.templateId === args.templateId));
    planSegments(task, [
      {
        id: name,
        key: name,
        kind: 'video',
        name,
        visualRole: region === '整屏' ? 'primary' : 'supporting',
        x: 0.02,
        y: 0.14,
        w: name === 'comments' ? 0.96 : 0.5,
        h: 0.5,
        start: 0,
        duration: 1.5,
      },
    ]);
    await commitProductionPlan(task, root, {
      background: 'none',
      music: 'none',
      sounds: 'none',
      jobs: [{ key: name, steps: [{ tool: 'reference_motion', args }] }],
    });
    const run = await runProductionPlan(task, {
      root,
      signal,
      save: async () => {},
      execute: async (call) => {
        assert.equal(call.function.name, 'reference_motion');
        const args = JSON.parse(call.function.arguments);
        const ticket = beginSegmentJob(task, name, { tool: call.function.name, args });
        const result = await referenceMotion(task, ctx, root, args, signal);
        settleSegmentJob(task, ticket, {
          ...result,
          url: pathToFileURL(join(root, result.file)).href,
          assetId: name,
        });
        return result;
      },
    });
    const j = run.jobs[0];
    assert.equal(j.status, 'ready', j.error);
    const scene = productionScene(task);
    assert.ok(scene.html.includes('data-alpha-master="' + j.output.master + '"'));
    assert.ok(scene.html.includes(j.output.file));
    for (const f of [j.output.file, j.output.master]) {
      assert.ok((await readFile(join(root, f))).length > 100);
      if (process.env.REFERENCE_OUTPUT)
        await copyFile(
          join(root, f),
          join(process.env.REFERENCE_OUTPUT, name + (f.endsWith('.mov') ? '.mov' : '.webm')),
        );
    }
    console.log(
      JSON.stringify({
        name,
        region,
        status: j.status,
        media: j.output.media,
        validation: j.output.validation,
      }),
    );
  }
} finally {
  await rm(root, { recursive: true, force: true });
}
