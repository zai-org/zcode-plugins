// 已于 2026-12-03 核对天御 API 中心的签名指南。
// 保留官方示例行为；编码、nonce 并发及重复参数问题见 ../signing.md。
let paramsMap = new Map();
if (pm.request.url.query.length !== 0) {
    var query = pm.request.url.query.all();
    query.forEach((element) => {
        if (!element.disabled) {
            paramsMap.set(element.key, element.value);
        }
    });
}
if (pm.request.body.formdata !== undefined) {
    var formdata = pm.request.body.formdata.all();
    formdata.forEach((element) => {
        if (!element.disabled) {
            if (element.type === 'file') {
                srcList = element.src.split('/');
                paramsMap.set(element.key, srcList[srcList.length - 1]);
            } else {
                paramsMap.set(element.key, element.value);
            }
        }
    });
}
var paramsMapStr = '';
const paramsSortedByKey = new Map([...paramsMap.entries()].sort());
for (let [key, value] of paramsSortedByKey) {
    paramsMapStr += key + '=' + value + '&';
}
var params = paramsMapStr.substr(0, paramsMapStr.length - 1);
var timestamp = new Date().getTime();
var nonce = timestamp;
var secret = pm.globals.get('api_key');
var requestURI = pm.request.url.getPath();
var body = '';
body = `${requestURI}${params}${nonce}${timestamp}${secret}`;
pm.environment.set('sign', CryptoJS.MD5(body).toString());
pm.environment.set('nonce', nonce);
pm.environment.set('timestamp', timestamp);
