'use strict';

// Non-blocking broadcast job queue.
//
// Telegram long polling waits for update handlers to settle before it asks for
// another batch of updates. A broadcast that is awaited inside an admin
// callback can therefore hold the polling cycle open for minutes and make
// unrelated user buttons appear frozen. This queue deliberately detaches the
// long delivery loop from the callback handler.
//
// Only one broadcast job is delivered at a time. Besides preventing duplicate
// rate-limit pressure, this reserves Bot API capacity for interactive user
// actions while a large broadcast is running.

const { randomUUID } = require('crypto');

const queue = [];
const recentJobs = new Map();
let activeJob = null;
let drainScheduled = false;
let draining = false;

const MAX_RECENT_JOBS = 100;

function makeJobId() {
  try { return randomUUID().split('-')[0]; }
  catch (_) { return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`; }
}

function snapshot(job) {
  return {
    id: job.id,
    status: job.status,
    queuedAt: job.queuedAt,
    startedAt: job.startedAt || null,
    completedAt: job.completedAt || null,
    error: job.error || '',
    result: job.result || null,
    queuePosition: job.status === 'queued'
      ? Math.max(1, queue.findIndex((candidate) => candidate.id === job.id) + 1)
      : 0,
  };
}

function trimHistory() {
  if (recentJobs.size <= MAX_RECENT_JOBS) return;
  const removable = [...recentJobs.values()]
    .filter((job) => job.status === 'completed' || job.status === 'failed')
    .sort((a, b) => Number(a.completedAt || 0) - Number(b.completedAt || 0));
  while (recentJobs.size > MAX_RECENT_JOBS && removable.length) {
    recentJobs.delete(removable.shift().id);
  }
}

function completionText(job, result) {
  const idSent = result && result.byLanguage && result.byLanguage.id
    ? Number(result.byLanguage.id.sent || 0)
    : 0;
  const enSent = result && result.byLanguage && result.byLanguage.en
    ? Number(result.byLanguage.en.sent || 0)
    : 0;
  return `📢 *Broadcast Selesai*\n\n🆔 Job: \`${job.id}\`\n🇮🇩 Indonesia: *${idSent}*\n🇬🇧 Inggris: *${enSent}*\n📨 Total terkirim: *${Number(result && result.sent || 0)}*\n❌ Gagal: *${Number(result && result.failed || 0)}*\n📌 Disematkan: *${Number(result && result.pinned || 0)}*\n⚠️ Gagal disematkan: *${Number(result && result.pinFailed || 0)}*`;
}

function failureText(job, error) {
  const message = String(error && error.message || error || 'Kesalahan broadcast tidak diketahui')
    .replace(/[`*_\[\]]/g, '')
    .slice(0, 800);
  return `❌ *Broadcast Gagal*\n\n🆔 Job: \`${job.id}\`\nError: ${message}`;
}

function notifyAdmins(text) {
  try {
    require('./adminNotifyService').notifyRaw(text);
  } catch (_) {
    // The delivery job itself must not fail just because an admin notification
    // could not be created.
  }
}

async function runJob(job) {
  activeJob = job;
  job.status = 'running';
  job.startedAt = new Date();
  try {
    const { sendBroadcast } = require('./broadcastService');
    const result = await sendBroadcast({
      ...job.payload,
      bot: job.bot,
    });
    job.result = result;
    job.status = 'completed';
    job.completedAt = new Date();
    notifyAdmins(completionText(job, result));
  } catch (error) {
    job.status = 'failed';
    job.error = String(error && error.message || error || 'Broadcast failed');
    job.completedAt = new Date();
    console.error(`[broadcast-job:${job.id}] failed:`, error);
    notifyAdmins(failureText(job, error));
  } finally {
    activeJob = null;
    trimHistory();
  }
}

async function drainQueue() {
  if (draining) return;
  draining = true;
  try {
    while (queue.length) {
      const job = queue.shift();
      await runJob(job);
      // Explicitly yield after each complete job before starting another one.
      await new Promise((resolve) => setImmediate(resolve));
    }
  } finally {
    draining = false;
    if (queue.length) scheduleDrain();
  }
}

function scheduleDrain() {
  if (drainScheduled || draining) return;
  drainScheduled = true;
  setImmediate(() => {
    drainScheduled = false;
    drainQueue().catch((error) => {
      draining = false;
      console.error('[broadcast-job] queue drain error:', error);
      if (queue.length) scheduleDrain();
    });
  });
}

function enqueueBroadcastJob({ bot, payload }) {
  if (!bot || !bot.telegram) throw new Error('A Telegram bot instance is required');
  if (!payload || typeof payload !== 'object') throw new Error('Broadcast payload is required');

  const job = {
    id: makeJobId(),
    bot,
    payload: { ...payload },
    status: 'queued',
    queuedAt: new Date(),
    startedAt: null,
    completedAt: null,
    result: null,
    error: '',
  };
  queue.push(job);
  recentJobs.set(job.id, job);
  scheduleDrain();
  return snapshot(job);
}

function getBroadcastJob(jobId) {
  const job = recentJobs.get(String(jobId || ''));
  return job ? snapshot(job) : null;
}

function getBroadcastQueueState() {
  return {
    running: Boolean(activeJob),
    active: activeJob ? snapshot(activeJob) : null,
    queued: queue.map(snapshot),
  };
}

// Test-only reset. It is intentionally not used by application code.
function _resetForTests() {
  queue.splice(0, queue.length);
  recentJobs.clear();
  activeJob = null;
  drainScheduled = false;
  draining = false;
}

module.exports = {
  enqueueBroadcastJob,
  getBroadcastJob,
  getBroadcastQueueState,
  _resetForTests,
};
