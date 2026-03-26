const DEFAULT_TEMPLATES = [
  "你好呀！资料与进群方式在我主页「置顶链接」，点进去即可加入粉丝群。需要我再帮你对一下细节的话，进群留言我就看到啦。",
  "你好～想了解的内容我整理在粉丝群里了。请先点我主页「置顶链接」进群，进群后按置顶指引操作即可。",
  "你好！最新资料会在粉丝群更新。麻烦先点我主页「置顶链接」进入群；若你有具体问题，进群后跟我说一声即可。"
];

function load() {
  chrome.storage.sync.get(
    {
      templates: DEFAULT_TEMPLATES,
      cooldownHours: 24,
      replyBtnText: "回复",
      batchReplyText: "详细都在粉丝群里，点我主页置顶链接加入，一起交流。",
      batchSelectLimit: 20
    },
    (data) => {
      const t = data.templates || DEFAULT_TEMPLATES;
      document.getElementById("t1").value = t[0] || "";
      document.getElementById("t2").value = t[1] || "";
      document.getElementById("t3").value = t[2] || "";
      document.getElementById("cooldownHours").value = data.cooldownHours ?? 24;
      document.getElementById("replyBtnText").value = data.replyBtnText || "回复";
      document.getElementById("batchReplyText").value = data.batchReplyText || "";
      document.getElementById("batchSelectLimit").value = data.batchSelectLimit ?? 20;
    }
  );
}

document.getElementById("save").addEventListener("click", () => {
  const templates = [
    document.getElementById("t1").value.trim(),
    document.getElementById("t2").value.trim(),
    document.getElementById("t3").value.trim()
  ];
  if (templates.some((s) => !s)) {
    document.getElementById("status").textContent = "请填写完整三套话术。";
    document.getElementById("status").style.color = "#c00";
    return;
  }
  const cooldownHours = Math.min(168, Math.max(1, parseInt(document.getElementById("cooldownHours").value, 10) || 24));
  const replyBtnText = (document.getElementById("replyBtnText").value || "回复").trim() || "回复";
  const batchReplyText = document.getElementById("batchReplyText").value.trim();
  const batchSelectLimit = Math.min(20, Math.max(1, parseInt(document.getElementById("batchSelectLimit").value, 10) || 20));
  if (!batchReplyText) {
    document.getElementById("status").textContent = "请填写批量回复统一文案。";
    document.getElementById("status").style.color = "#c00";
    return;
  }
  chrome.storage.sync.set({ templates, cooldownHours, replyBtnText, batchReplyText, batchSelectLimit }, () => {
    document.getElementById("status").textContent = "已保存。";
    document.getElementById("status").style.color = "#0a7";
  });
});

load();
