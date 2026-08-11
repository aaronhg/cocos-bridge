'use strict';
// 繁體中文字串。key 在 package.json 用 `i18n:cocos-bridge.<key>` 引用，
// 程式碼裡用 `Editor.I18n.t('cocos-bridge.<key>')`。namespace = 擴充名稱。
module.exports = {
  ext_title: 'Cocos Bridge',
  ext_desc: '一個 localhost HTTP 端點，讓外部工具遙控這個執行中的編輯器：重掃／重匯入資產、讀回實際場景、建立測試資產、送出並輪詢 build。',
  menu_start: '啟動',
  menu_stop: '停止',
};
