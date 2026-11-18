"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.validateHonorEdition = validateHonorEdition;
exports.parseHonorId = parseHonorId;
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
function text(value, maxLength) {
    if (typeof value !== 'string')
        return null;
    const trimmed = value.trim();
    return trimmed.length > 0 && trimmed.length <= maxLength && !trimmed.includes('\u0000') ? trimmed : null;
}
function team(value) {
    if (!isObject(value))
        return null;
    const name = text(value.name, 30);
    const captain = text(value.captain, 40);
    if (!name || !captain || !Array.isArray(value.members) || ![4, 5].includes(value.members.length))
        return null;
    const members = value.members.map(member => text(member, 40));
    if (!members.every((member) => member !== null))
        return null;
    return { name, captain, members };
}
function validateHonorEdition(body) {
    if (!isObject(body))
        return { error: '荣誉栏内容格式不正确' };
    if (typeof body.edition !== 'number' || !Number.isInteger(body.edition) || body.edition < 1 || body.edition > 9999) {
        return { error: '届数须为 1–9999 的整数' };
    }
    const mode = text(body.mode, 30);
    if (!mode)
        return { error: '请填写游戏模式，最多 30 个字符' };
    const champion = team(body.champion);
    const runnerUp = team(body.runnerUp);
    if (!champion || !runnerUp) {
        return { error: '请完整填写冠亚军队伍信息：每队含队长共 5 或 6 人，队名最多 30 个字符，战网 ID 最多 40 个字符' };
    }
    const ids = [champion.captain, ...champion.members, runnerUp.captain, ...runnerUp.members]
        .map(id => id.toLowerCase());
    if (new Set(ids).size !== ids.length)
        return { error: '本届队长及队员的战网 ID 不可重复' };
    return { data: { edition: body.edition, mode, champion, runnerUp } };
}
function parseHonorId(value) {
    if (typeof value !== 'string' || !/^[1-9]\d*$/.test(value))
        return null;
    const id = Number(value);
    return Number.isSafeInteger(id) && id <= 2147483647 ? id : null;
}
//# sourceMappingURL=champions.js.map