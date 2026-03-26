const COMMENT_URL = "https://creator.douyin.com/creator-micro/interactive/comment";

document.getElementById("open").addEventListener("click", () => {
  chrome.tabs.create({ url: COMMENT_URL });
});

document.getElementById("opts").addEventListener("click", () => {
  if (chrome.runtime.openOptionsPage) {
    chrome.runtime.openOptionsPage();
  }
});
