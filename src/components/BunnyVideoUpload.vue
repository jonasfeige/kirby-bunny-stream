<template>
  <k-section :label="displayLabel" class="k-bunny-video-upload-section">
    <!-- Upload zone -->
    <div
      class="k-bunny-upload-zone"
      :class="{ 'is-dragging': isDragging }"
      @dragover.prevent="onDragOver"
      @dragleave.prevent="onDragLeave"
      @drop.prevent="onDrop"
      @click="openFilePicker"
    >
      <!-- .stop on click: opening the picker for an interrupted item clicks this input; that
           click must not reach the zone's handler, which would forget which item it is for -->
      <input
        ref="fileInput"
        type="file"
        :accept="accept"
        multiple
        class="k-bunny-file-input"
        @click.stop
        @change="onFileSelect"
      >

      <!-- Upload queue -->
      <div v-if="uploads.length > 0" class="k-bunny-upload-queue">
        <div
          v-for="upload in uploads"
          :key="upload.id"
          class="k-bunny-upload-item"
          :class="['is-' + upload.status, { 'is-expired': upload.expired }]"
          @click.stop="onItemClick(upload)"
          @dragover.prevent.stop
          @drop.prevent.stop="onItemDrop(upload, $event)"
        >
          <div class="k-bunny-upload-item-info">
            <span class="k-bunny-upload-item-name" :title="upload.filename">{{ upload.filename }}</span>
            <!-- While uploading, the progress line below already shows the size -->
            <span v-if="upload.status !== 'uploading'" class="k-bunny-upload-item-size">{{ formatSize(upload.size) }}</span>
          </div>

          <!-- Progress bar -->
          <template v-if="upload.status === 'uploading'">
            <div class="k-bunny-upload-progress-bar">
              <div
                class="k-bunny-upload-progress-fill"
                :style="{ width: upload.progress + '%' }"
              />
            </div>
            <div class="k-bunny-upload-progress-text">
              {{ upload.progress.toFixed(0) }}% · {{ formatSize(upload.uploaded) }} / {{ formatSize(upload.size) }}
            </div>
          </template>

          <!-- Status indicators -->
          <div v-else-if="upload.status === 'pending'" class="k-bunny-upload-status">
            {{ $t('bunny-stream.upload.waiting') }}
          </div>
          <div v-else-if="upload.status === 'initializing'" class="k-bunny-upload-status">
            {{ $t('bunny-stream.upload.initializing') }}
          </div>
          <div v-else-if="upload.status === 'interrupted'" class="k-bunny-upload-status is-interrupted">
            <template v-if="upload.expired">
              {{ $t('bunny-stream.upload.expired') }}
            </template>
            <template v-else>
              {{ $t('bunny-stream.upload.interrupted', { percent: upload.progress.toFixed(0) }) }}
            </template>
          </div>
          <div v-else-if="upload.status === 'finalizing'" class="k-bunny-upload-status">
            {{ $t('bunny-stream.upload.finalizing') }}
          </div>
          <div v-else-if="upload.status === 'complete'" class="k-bunny-upload-status is-success">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <polyline points="20 6 9 17 4 12" />
            </svg>
            {{ $t('bunny-stream.upload.complete') }}
          </div>
          <div v-else-if="upload.status === 'error'" class="k-bunny-upload-status is-error">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <circle cx="12" cy="12" r="10" />
              <line x1="15" y1="9" x2="9" y2="15" />
              <line x1="9" y1="9" x2="15" y2="15" />
            </svg>
            {{ upload.error || $t('bunny-stream.upload.error.transfer') }}
          </div>

          <!-- Cancel a waiting or running upload -->
          <div
            v-if="upload.status === 'uploading' || upload.status === 'pending' || upload.status === 'initializing'"
            class="k-bunny-upload-actions"
          >
            <button
              type="button"
              class="k-bunny-upload-action is-negative"
              :title="$t('bunny-stream.upload.cancel')"
              @click.stop="cancel(upload.id)"
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <line x1="18" y1="6" x2="6" y2="18" />
                <line x1="6" y1="6" x2="18" y2="18" />
              </svg>
            </button>
          </div>

          <!-- Retry or dismiss a failed upload -->
          <div v-else-if="upload.status === 'error' || upload.status === 'interrupted'" class="k-bunny-upload-actions">
            <button
              v-if="upload.status === 'error'"
              type="button"
              class="k-bunny-upload-action"
              :title="$t('bunny-stream.upload.retry')"
              @click.stop="retry(upload.id)"
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <polyline points="23 4 23 10 17 10" />
                <path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10" />
              </svg>
            </button>
            <button
              type="button"
              class="k-bunny-upload-action is-negative"
              :title="$t(upload.stage === 'finalize' ? 'bunny-stream.upload.dismissKeep' : 'bunny-stream.upload.dismiss')"
              @click.stop="dismiss(upload.id)"
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <line x1="18" y1="6" x2="6" y2="18" />
                <line x1="6" y1="6" x2="18" y2="18" />
              </svg>
            </button>
          </div>
        </div>
      </div>
      <!-- Prompt: always there, also below listed uploads; more files simply join the queue -->
      <div class="k-bunny-upload-idle" :class="{ 'has-queue': uploads.length > 0 }">
        <div class="k-bunny-upload-icon">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
            <polyline points="17 8 12 3 7 8" />
            <line x1="12" y1="3" x2="12" y2="15" />
          </svg>
        </div>
        <div class="k-bunny-upload-text">
          <strong>{{ $t('bunny-stream.upload.drop') }}</strong> <span>{{ $t('bunny-stream.upload.browse') }}</span>
        </div>
      </div>
    </div>

    <!-- Help below the zone, as in Kirby's own sections; HTML from the section API (KirbyText) -->
    <footer v-if="loadedHelp" class="k-bunny-upload-help">
      <k-text class="k-help" :html="loadedHelp" />
    </footer>
  </k-section>
</template>

<script>
import { getUploadManager } from '../panelUploadManager.js';

export default {
  props: {
    // Props from blueprint
    // Label and help as written in the blueprint: a text, or one text per language.
    // The section API returns them resolved for the Panel language, see load(); help is
    // only shown from there, as HTML.
    label: {
      type: [String, Object],
      default: null
    },
    help: {
      type: [String, Object],
      default: null
    },
    accept: {
      type: String,
      default: 'video/*'
    },
    max: {
      type: Number,
      default: null
    },
    // Section name for API calls
    name: {
      type: String,
      required: true
    },
    // Parent info passed by Panel
    parent: {
      type: String,
      default: null
    }
  },

  data() {
    return {
      isDragging: false,
      // The interrupted upload the file picker was opened for; null when opened by the zone
      continuing: null,
      // Plain snapshots from the upload manager, which owns the queue and outlives this section
      uploads: [],
      // Label and help in the Panel language, loaded from the section API
      loaded: false,
      loadedLabel: null,
      loadedHelp: null,
      // Data loaded from section API
      parentType: 'page',
      parentId: null,
      apiEndpoint: 'bunny-stream',
      // Collection option loaded from section
      collectionOption: null
    };
  },

  computed: {
    // Which of the manager's uploads belong to this section
    // Until the section API has answered, show the blueprint's text if it is a plain one
    displayLabel() {
      if (this.loaded) {
        return this.loadedLabel;
      }
      return typeof this.label === 'string' ? this.label : this.$t('bunny-stream.upload.label');
    },

    scope() {
      return `${this.parent}:${this.name}`;
    }
  },

  created() {
    this.manager = getUploadManager();
    this.unsubscribe = this.manager.subscribe(() => this.sync());
    this.sync();
    // Uploads a closed browser tab left unfinished; they show up through sync()
    this.manager.restore();
    // Uploads need the parent this section belongs to, which the section API returns
    this.ready = this.load();
  },

  beforeDestroy() {
    this.unsubscribe();
  },

  methods: {
    async load() {
      try {
        const response = await this.$api.get(this.parent + '/sections/' + this.name);
        this.parentType = response.parentType ?? 'page';
        this.parentId = response.parentId ?? null;
        this.apiEndpoint = response.apiEndpoint ?? 'bunny-stream';
        this.collectionOption = response.collection ?? null;
        this.loadedLabel = response.label ?? this.$t('bunny-stream.upload.label');
        this.loadedHelp = response.help ?? null;
        this.loaded = true;
      } catch (error) {
        console.error('Failed to load section data:', error);
      }
    },

    sync() {
      this.uploads = this.manager.list(this.scope);
    },

    // The zone takes any new video, also while others are uploading: it joins the queue
    openFilePicker() {
      this.continuing = null;
      this.$refs.fileInput.click();
    },

    onDragOver() {
      this.isDragging = true;
    },

    onDragLeave() {
      this.isDragging = false;
    },

    onDrop(event) {
      this.isDragging = false;
      this.queueFiles(Array.from(event.dataTransfer.files));
    },

    onFileSelect(event) {
      const files = Array.from(event.target.files);

      if (this.continuing !== null) {
        this.continueUpload(this.continuing, files);
        this.continuing = null;
      } else {
        this.queueFiles(files);
      }

      // Reset input so same file can be selected again
      event.target.value = '';
    },

    // Where uploads from this field go
    context() {
      return {
        scope: this.scope,
        apiEndpoint: this.apiEndpoint,
        parentType: this.parentType,
        parentId: this.parentId,
        collection: this.collectionOption
      };
    },

    async queueFiles(files) {
      await this.ready;
      const queued = this.manager.add(files, this.context());

      if (queued === 0) {
        this.$panel.notification.error(this.$t('bunny-stream.upload.videosOnly'));
      }
    },

    // An interrupted item takes only its own file again, by click or by drop.
    // Clicks on any other item do nothing, so a near miss on its buttons opens no picker.
    onItemClick(upload) {
      if (upload.status === 'interrupted' && !upload.expired) {
        this.continuing = upload;
        this.$refs.fileInput.click();
      }
    },

    onItemDrop(upload, event) {
      this.isDragging = false;
      const files = Array.from(event.dataTransfer.files);

      if (upload.status === 'interrupted' && !upload.expired) {
        this.continueUpload(upload, files);
      } else {
        this.queueFiles(files);
      }
    },

    async continueUpload(upload, files) {
      await this.ready;
      const context = this.context();

      if (!files.some(file => this.manager.continueWith(upload.id, file, context))) {
        this.$panel.notification.error(
          this.$t('bunny-stream.upload.wrongFile', { filename: upload.filename, size: this.formatSize(upload.size) })
        );
      }
    },

    cancel(id) {
      this.manager.cancel(id);
    },

    retry(id) {
      this.manager.retry(id);
    },

    dismiss(id) {
      this.manager.dismiss(id);
    },

    formatSize(bytes) {
      if (bytes === 0) return '0 B';
      const k = 1024;
      const sizes = ['B', 'KB', 'MB', 'GB'];
      const i = Math.floor(Math.log(bytes) / Math.log(k));
      return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + ' ' + sizes[i];
    }
  }
};
</script>

<style>
.k-bunny-upload-zone {
  border: 1px dashed var(--color-gray-400);
  border-radius: var(--rounded);
  padding: var(--spacing-6);
  background: var(--color-background);
  cursor: pointer;
}

.k-bunny-upload-zone:hover {
  background: var(--color-gray-100);
}

.k-bunny-upload-zone.is-dragging {
  background: var(--color-gray-200);
  border-color: var(--color-focus);
}


.k-bunny-file-input {
  display: none;
}

.k-bunny-upload-idle {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--spacing-3);
  text-align: center;
}

.k-bunny-upload-icon {
  width: 2rem;
  height: 2rem;
  color: var(--color-text-dimmed);
}

.k-bunny-upload-icon svg {
  width: 100%;
  height: 100%;
}

.k-bunny-upload-text {
  font-size: var(--text-sm);
  line-height: var(--leading-normal);
  color: var(--color-text);
}

/* Same weight as Kirby's section and field labels */
.k-bunny-upload-text strong {
  font-weight: var(--font-semi);
}

.k-bunny-upload-text span {
  color: var(--color-text-dimmed);
}

.k-bunny-upload-help {
  margin-top: var(--spacing-2);
}

/* The prompt below listed uploads: smaller, without the icon */
.k-bunny-upload-idle.has-queue {
  margin-top: var(--spacing-4);
}

.k-bunny-upload-idle.has-queue .k-bunny-upload-icon {
  display: none;
}

/* Upload queue */
.k-bunny-upload-queue {
  display: flex;
  flex-direction: column;
  gap: var(--spacing-2);
}

/* Like Kirby's own list items: a card that stands out from the zone, hovered or not */
.k-bunny-upload-item {
  background: var(--item-color-back);
  box-shadow: var(--shadow);
  border-radius: var(--rounded-sm);
  padding: var(--spacing-3);
  position: relative;
}

.k-bunny-upload-item.is-interrupted:not(.is-expired) {
  cursor: pointer;
}

.k-bunny-upload-item.is-interrupted:not(.is-expired):hover {
  box-shadow: var(--shadow-md);
}

.k-bunny-upload-item-info {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  margin-bottom: var(--spacing-2);
  padding-right: calc(3.5rem + var(--spacing-3));
}

.k-bunny-upload-item-name {
  font-size: var(--text-sm);
  color: var(--color-gray-900);
  line-height: var(--leading-snug);
  /* Long names wrap onto a second line before they are cut off */
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  overflow: hidden;
  overflow-wrap: anywhere;
}

.k-bunny-upload-item-size {
  font-size: var(--text-xs);
  color: var(--color-gray-600);
  flex-shrink: 0;
  margin-left: var(--spacing-2);
}

/* Progress bar */
.k-bunny-upload-progress-bar {
  height: 4px;
  background: var(--color-gray-300);
  border-radius: 2px;
  overflow: hidden;
  margin-bottom: var(--spacing-1);
}

.k-bunny-upload-progress-fill {
  height: 100%;
  background: var(--color-focus);
  border-radius: 2px;
}

.k-bunny-upload-progress-text {
  font-size: var(--text-xs);
  color: var(--color-gray-600);
}

/* Status indicators */
.k-bunny-upload-status {
  display: flex;
  align-items: flex-start;
  line-height: 1.4;
  gap: var(--spacing-1);
  font-size: var(--text-xs);
  color: var(--color-gray-600);
}

.k-bunny-upload-status svg {
  width: 1rem;
  height: 1rem;
  flex-shrink: 0;
}

.k-bunny-upload-status.is-success {
  color: var(--color-positive);
}

.k-bunny-upload-status.is-interrupted {
  color: var(--color-red-700);
}

.k-bunny-upload-status.is-error {
  color: var(--color-negative);
}

/* Cancel, retry and dismiss buttons */
.k-bunny-upload-actions {
  position: absolute;
  top: var(--spacing-3);
  right: var(--spacing-3);
  display: flex;
  gap: var(--spacing-2);
}

.k-bunny-upload-action {
  width: 1.5rem;
  height: 1.5rem;
  padding: 0;
  border: none;
  background: transparent;
  border-radius: var(--rounded-sm);
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--color-text-dimmed);
}

.k-bunny-upload-action:hover {
  color: var(--color-text);
}

.k-bunny-upload-action.is-negative:hover {
  color: var(--color-negative);
}

.k-bunny-upload-action svg {
  width: 1rem;
  height: 1rem;
}
</style>
