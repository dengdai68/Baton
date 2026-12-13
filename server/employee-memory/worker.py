"""Employee-scoped MCP facade over mcp-memory-service. All ownership comes from the host."""
import asyncio
import os
import json
import fcntl
import re
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from importlib.metadata import version
from pathlib import Path
from typing import Literal

# Import upstream only after binding its configuration to the employee directory.
# Provider processes may have their own embedding API, cloud sync or dotenv settings.
base = Path(os.environ["MCP_MEMORY_BASE_DIR"])
os.chdir(base)
os.environ["PYTHON_DOTENV_DISABLED"] = "1"
allowed = {"MCP_MEMORY_BASE_DIR", "MCP_MEMORY_SQLITE_PATH", "MCP_AGENT_ID",
           "MCP_MEMORY_ALLOW_HASH_EMBEDDINGS"}
for key in list(os.environ):
    if key.startswith("MCP_") and key not in allowed:
        del os.environ[key]
os.environ.update(MCP_MEMORY_STORAGE_BACKEND="sqlite_vec", MCP_CONSOLIDATION_ENABLED="false",
                  MCP_MEMORY_ONNX_ALLOW_DOWNLOAD="0", MCP_MDNS_ENABLED="false", HF_HUB_OFFLINE="1")
os.environ["HOME"] = str(base)
model_name = "paraphrase-multilingual-MiniLM-L12-v2"
model_home = os.environ.get("BATON_MEMORY_MODEL_HOME")
if model_home:
    # Only immutable model weights are shared. Native library caches stay in the employee directory.
    relative = Path(".cache/mcp_memory/onnx_models") / model_name
    target = Path(model_home) / relative
    local = base / relative
    local.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    try:
        local.symlink_to(target, target_is_directory=True)
    except FileExistsError:
        if not local.is_symlink() or local.readlink() != target:
            raise ValueError("员工记忆模型目录不匹配")
    import onnxruntime
    onnxruntime.disable_telemetry_events()

from mcp.server.fastmcp import FastMCP
from mcp_memory_service.services.memory_service import MemoryService
from mcp_memory_service.storage.sqlite_vec import SqliteVecMemoryStorage
from mcp_memory_service.utils.hashing import generate_content_hash


store = None
lock = asyncio.Lock()


@asynccontextmanager
async def lifecycle(server):
    try:
        yield {}
    finally:
        if store is not None:
            await store.close()


mcp = FastMCP("baton_memory", lifespan=lifecycle)


async def effective_record(storage, key):
    record = await storage.get_by_hash(key)
    if record is None:
        return None
    lineage = await storage._get_supersession_map([key], store="default")
    if key not in lineage or lineage[key][0]:
        raise ValueError("该记忆已更正或无法核对版本")
    until = record.metadata.get("expiresAt")
    if until is not None and until <= datetime.now(timezone.utc).timestamp():
        raise ValueError("记忆已过期")
    return record


async def database():
    global store
    if store is None:
        if version("mcp-memory-service") != "13.3.0":
            raise ValueError("员工记忆服务版本不匹配")
        path = Path(os.environ["MCP_MEMORY_SQLITE_PATH"])
        if any(Path(str(path) + suffix).is_symlink() for suffix in ("", "-wal", "-shm", "-journal")):
            raise ValueError("记忆数据库路径无效")
        candidate = SqliteVecMemoryStorage(str(path), embedding_model=model_name)
        try:
            await candidate.initialize()
        except Exception:
            await candidate.close()
            raise
        store = candidate
    return store


def text(value, maximum):
    value = value.strip()
    if not value or len(value) > maximum:
        raise ValueError("记忆文本长度无效")
    return value


def record_id(value):
    if not re.fullmatch(r"[0-9a-f]{64}", value):
        raise ValueError("记忆编号无效")
    return value


def expiry(value):
    if value is None:
        return None
    date = datetime.fromisoformat(value)
    if date.tzinfo is None:
        raise ValueError("有效期应包含时区")
    return date.timestamp()


@asynccontextmanager
async def operation():
    # One process per native invocation. Protect multi-step upstream writes from concurrent employees' turns.
    async with lock:
        fd = os.open(base / "worker.lock", os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
        try:
            await asyncio.to_thread(fcntl.flock, fd, fcntl.LOCK_EX)
            yield
        finally:
            os.close(fd)


def source():
    return {"source": json.loads(os.environ["BATON_MEMORY_SOURCE"])}


def writable(value):
    value = text(value, 2000)
    if re.search(r"-----BEGIN [A-Z ]*PRIVATE KEY-----|(?:sk-proj-|gh[pousr]_)[A-Za-z0-9_-]{20,}|(?:authorization|api[_-]?key|password|密码|密钥)\s*[:=：]\s*\S+", value, re.I):
        raise ValueError("不能将凭据写入员工记忆")
    return value


def scope_tag(scope):
    if scope == "employee":
        return "scope:employee"
    return "scope:" + os.environ["BATON_MEMORY_CONTEXT"]


@mcp.tool()
async def remember(content: str, expires_at: str | None = None, scope: Literal["employee", "context"] = "employee") -> dict:
    """Save a confirmed long-term preference or fact for this employee. Optional ISO deadline with timezone."""
    content = writable(content)
    tag = scope_tag(scope)
    deadline = expiry(expires_at)
    if deadline is not None and deadline <= datetime.now(timezone.utc).timestamp():
        raise ValueError("记忆已过期")
    async with operation():
        storage = await database()
        key = generate_content_hash(content)
        existing = await effective_record(storage, key)
        if existing and tag in existing.tags and existing.metadata.get("expiresAt") == deadline:
            return {"id": key, "saved": True, "alreadyExists": True}
        if existing:
            raise ValueError("相同内容已存在且适用范围或截止时间不同")
        result = await MemoryService(storage).store_memory(
            content, tags=[tag], metadata={**source(), "expiresAt": deadline}, agent_id=os.environ["MCP_AGENT_ID"]
        )
        if not result["success"]:
            raise ValueError("未保存，记忆已删除、相似或与现有记录冲突")
        return {"id": key, "saved": True}


@mcp.tool()
async def recall(query: str, mode: Literal["exact", "hybrid"] = "hybrid") -> list[dict]:
    """Find relevant, currently effective memories of this employee. Use exact for literal terms."""
    async with operation():
        storage = await database()
        result = await storage.search_memories(query=text(query, 500), mode=mode, tags=[scope_tag("employee"), scope_tag("context")], limit=30)
        if result.get("error"):
            raise ValueError("检索记忆失败")
        now = datetime.now(timezone.utc).timestamp()
        matches = []
        for row in result["memories"]:
            # Memory.to_dict flattens application metadata into each search result.
            until = row.get("expiresAt")
            if until is not None and until <= now:
                continue
            matches.append({"id": row["content_hash"], "content": row["content"], "source": row.get("source"), "score": row.get("similarity_score", 0)})
            if len(matches) == 5:
                break
        return matches


@mcp.tool()
async def correct(id: str, content: str) -> dict:
    """Replace a selected fact after an explicit correction. Return the new memory ID."""
    key, content = record_id(id), writable(content)
    async with operation():
        storage = await database()
        old = await effective_record(storage, key)
        if old is None or not set(old.tags).intersection([scope_tag("employee"), scope_tag("context")]):
            raise ValueError("找不到有效的旧记忆")
        ok, _, new_key = await MemoryService(storage).evolve_memory(
            key, content, metadata={**old.metadata, **source()}, store="default"
        )
        if not ok:
            raise ValueError("记忆更正失败")
        return {"id": new_key, "replaces": key}


@mcp.tool()
async def forget(id: str) -> dict:
    """Forget a selected memory when the user requests it. Stop returning it in future recalls."""
    async with operation():
        storage = await database()
        old = await storage.get_by_hash(record_id(id))
        if old is None or not set(old.tags).intersection([scope_tag("employee"), scope_tag("context")]):
            raise ValueError("找不到该范围内的记忆")
        result = await MemoryService(storage).delete_memory(id)
        if not result["success"]:
            raise ValueError("记忆删除失败或记录不存在")
        return {"id": id, "forgotten": True}


if __name__ == "__main__":
    os.umask(0o077)
    mcp.run(transport="stdio")
