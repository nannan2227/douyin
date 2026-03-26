chrome.runtime.onInstalled.addListener(() => {
  // 首次安装时使用默认话术（与 options 默认值一致）
  chrome.storage.sync.get(["templates"], (data) => {
    if (!data.templates || !Array.isArray(data.templates) || data.templates.length < 3) {
      chrome.storage.sync.set({
        templates: [
          "你好呀！资料与进群方式在我主页「置顶链接」，点进去即可加入粉丝群。需要我再帮你对一下细节的话，进群留言我就看到啦。",
          "你好～想了解的内容我整理在粉丝群里了。请先点我主页「置顶链接」进群，进群后按置顶指引操作即可。",
          "你好！最新资料会在粉丝群更新。麻烦先点我主页「置顶链接」进入群；若你有具体问题，进群后跟我说一声即可。"
        ]
      });
    }
  });
});
