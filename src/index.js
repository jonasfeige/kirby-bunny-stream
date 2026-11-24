import BunnyVideoPreview from "./components/BunnyVideoPreview.vue";
import BunnyVideoUpload from "./components/BunnyVideoUpload.vue";

window.panel.plugin("jonasfeige/kirby-bunny-stream", {
  components: {
    "k-bunny-video-preview": BunnyVideoPreview
  },
  fields: {
    "bunny-video-upload": BunnyVideoUpload
  }
});
