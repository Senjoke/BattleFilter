"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = require("express");
const db_1 = __importDefault(require("../config/db"));
const auth_1 = require("../middlewares/auth");
const champions_1 = require("../utils/champions");
const router = (0, express_1.Router)();
const columns = `id, edition, game_mode AS mode,
  jsonb_build_object('name', champion_name, 'captain', champion_captain, 'members', champion_members) AS champion,
  jsonb_build_object('name', runner_up_name, 'captain', runner_up_captain, 'members', runner_up_members) AS "runnerUp"`;
function jsonError(res, code, message) {
    return res.status(code).json({ success: false, code, message, data: null });
}
function validateTenant(req, res, next) {
    if (typeof req.tenantId !== 'string' || !req.tenantId.trim() || req.tenantId.length > 50 || req.tenantId.includes('\u0000')) {
        return jsonError(res, 400, '社区 ID 无效');
    }
    next();
}
function requireAdmin(req, res, next) {
    const user = req.user;
    // Captain tokens use the same signing key but must not grant archive administration.
    if (user?.role !== 'admin' || user.tenantId !== req.tenantId) {
        return jsonError(res, 403, '无权管理该社区的荣誉墙');
    }
    next();
}
function handleWriteError(res, error) {
    if (error?.code === '23505') {
        return jsonError(res, 409, '该届荣誉栏已存在，请填写其他届数');
    }
    console.error('Save champions error:', error);
    return jsonError(res, 500, '保存荣誉栏失败');
}
async function list(req, res) {
    try {
        const result = await db_1.default.query(`SELECT ${columns} FROM champions WHERE tenant_id = $1 ORDER BY edition DESC`, [req.tenantId]);
        res.setHeader('Cache-Control', 'no-store');
        return res.json({ success: true, code: 200, message: '获取荣誉墙成功', data: result.rows });
    }
    catch (error) {
        console.error('Fetch champions error:', error);
        return jsonError(res, 500, '获取荣誉墙失败');
    }
}
router.get('/champions', validateTenant, list);
router.use('/admin/champions', validateTenant, auth_1.authMiddleware, requireAdmin);
router.get('/admin/champions', list);
router.post('/admin/champions', async (req, res) => {
    const validation = (0, champions_1.validateHonorEdition)(req.body);
    if (!validation.data)
        return jsonError(res, 400, validation.error);
    const { edition, mode, champion, runnerUp } = validation.data;
    try {
        const result = await db_1.default.query(`INSERT INTO champions (tenant_id, edition, game_mode, champion_name, champion_captain, champion_members,
        runner_up_name, runner_up_captain, runner_up_members)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9::jsonb) RETURNING ${columns}`, [req.tenantId, edition, mode, champion.name, champion.captain, JSON.stringify(champion.members),
            runnerUp.name, runnerUp.captain, JSON.stringify(runnerUp.members)]);
        return res.status(201).json({ success: true, code: 201, message: '荣誉栏已添加', data: result.rows[0] });
    }
    catch (error) {
        return handleWriteError(res, error);
    }
});
router.put('/admin/champions/:id', async (req, res) => {
    const id = (0, champions_1.parseHonorId)(req.params.id);
    if (id === null)
        return jsonError(res, 400, '荣誉栏 ID 无效');
    const validation = (0, champions_1.validateHonorEdition)(req.body);
    if (!validation.data)
        return jsonError(res, 400, validation.error);
    const { edition, mode, champion, runnerUp } = validation.data;
    try {
        const result = await db_1.default.query(`UPDATE champions SET edition = $1, game_mode = $2, champion_name = $3, champion_captain = $4,
        champion_members = $5::jsonb, runner_up_name = $6, runner_up_captain = $7, runner_up_members = $8::jsonb,
        updated_at = CURRENT_TIMESTAMP
       WHERE id = $9 AND tenant_id = $10 RETURNING ${columns}`, [edition, mode, champion.name, champion.captain, JSON.stringify(champion.members),
            runnerUp.name, runnerUp.captain, JSON.stringify(runnerUp.members), id, req.tenantId]);
        if (result.rowCount === 0)
            return jsonError(res, 404, '荣誉栏不存在或已被删除');
        return res.json({ success: true, code: 200, message: '荣誉栏已更新', data: result.rows[0] });
    }
    catch (error) {
        return handleWriteError(res, error);
    }
});
router.delete('/admin/champions/:id', async (req, res) => {
    const id = (0, champions_1.parseHonorId)(req.params.id);
    if (id === null)
        return jsonError(res, 400, '荣誉栏 ID 无效');
    try {
        const result = await db_1.default.query('DELETE FROM champions WHERE id = $1 AND tenant_id = $2 RETURNING id', [id, req.tenantId]);
        if (result.rowCount === 0)
            return jsonError(res, 404, '荣誉栏不存在或已被删除');
        return res.json({ success: true, code: 200, message: '荣誉栏已删除', data: { id } });
    }
    catch (error) {
        console.error('Delete champions error:', error);
        return jsonError(res, 500, '删除荣誉栏失败');
    }
});
exports.default = router;
//# sourceMappingURL=champions.js.map