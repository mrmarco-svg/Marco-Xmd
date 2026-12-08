import { checkWinner, getWinningLine, isBoardFull, getBestMove } from './ai.js';

export default function initTicTacToe(container, controlsContainer) {
    container.innerHTML = `
        <div style="display:flex;gap:8px;justify-content:center;margin-bottom:12px;flex-wrap:wrap" role="group" aria-label="Mode de jeu">
            <button type="button" id="tttModeAI">🤖 Contre l’IA</button>
            <button type="button" id="tttModeDuo">👥 Deux joueurs (local)</button>
        </div>
        <div style="display:flex;gap:8px;justify-content:center;margin-bottom:16px;flex-wrap:wrap" role="group" aria-label="Taille du plateau">
            <button type="button" data-size="3" class="ttt-size-btn">3 × 3</button>
            <button type="button" data-size="4" class="ttt-size-btn">4 × 4</button>
            <button type="button" data-size="5" class="ttt-size-btn">5 × 5</button>
        </div>
        <div id="tttStatus" role="status" aria-live="polite" style="text-align:center;margin-bottom:12px;font-weight:700;color:var(--primary);font-family:'JetBrains Mono',monospace;font-size:.9rem"></div>
        <div id="tttBoard" style="display:grid;justify-content:center;touch-action:manipulation;user-select:none" role="grid" aria-label="Plateau de morpion"></div>
        <div id="tttScore" aria-live="polite" style="text-align:center;margin-top:14px;font-family:'JetBrains Mono',monospace;font-size:13px;color:var(--text-soft)"></div>
    `;
    controlsContainer.innerHTML = `<button type="button" id="tttRestart" style="margin-top:12px;padding:10px;width:100%;border-radius:10px;background:var(--surface-alt);color:var(--text);border:1px solid var(--border);font-weight:700;cursor:pointer">🔄 Nouvelle partie</button>`;

    let size = 3, mode = 'ai', board = [], gameover = false, thinking = false, currentPlayer = 'X';
    let aiTimer = null, stopped = false;
    const boardEl = container.querySelector('#tttBoard');
    const statusEl = container.querySelector('#tttStatus');
    const scoreEl = container.querySelector('#tttScore');
    const buttonAI = container.querySelector('#tttModeAI');
    const buttonDuo = container.querySelector('#tttModeDuo');
    const scores = {
        player: read('ttt_w'), ai: read('ttt_a'), draws: read('ttt_d'),
        x: read('ttt_x_w'), o: read('ttt_o_w')
    };

    function read(key) {
        try { return Math.max(0, Number.parseInt(localStorage.getItem(key) || '0', 10) || 0); }
        catch { return 0; }
    }
    function save(key, value) {
        try { localStorage.setItem(key, String(value)); } catch { /* Stockage facultatif. */ }
    }
    function styleModeButtons() {
        [[buttonAI, mode === 'ai'], [buttonDuo, mode === 'duo']].forEach(([button, active]) => {
            button.style.cssText = `padding:8px 14px;border-radius:20px;background:${active ? 'var(--primary)' : 'var(--surface-alt)'};color:${active ? '#fff' : 'var(--text)'};border:${active ? 'none' : '1px solid var(--border)'};font-weight:700;cursor:pointer`;
            button.setAttribute('aria-pressed', String(active));
        });
        container.querySelectorAll('.ttt-size-btn').forEach(button => {
            const active = Number(button.dataset.size) === size;
            button.style.cssText = `padding:8px 16px;border-radius:20px;background:${active ? 'var(--primary)' : 'var(--surface-alt)'};color:${active ? '#fff' : 'var(--text)'};border:${active ? 'none' : '1px solid var(--border)'};font-weight:700;cursor:pointer;font-size:.85rem`;
            button.setAttribute('aria-pressed', String(active));
        });
    }
    function updateScore() {
        scoreEl.textContent = mode === 'ai'
            ? `Vous : ${scores.player} · IA : ${scores.ai} · Nuls : ${scores.draws}`
            : `Joueur X : ${scores.x} · Joueur O : ${scores.o} · Nuls : ${scores.draws}`;
    }
    function setStatus(text, color = currentPlayer === 'X' ? 'var(--primary)' : 'var(--danger)') {
        statusEl.textContent = text;
        statusEl.style.color = color;
    }
    function updateTurnStatus() {
        setStatus(mode === 'ai' ? (thinking ? '🤖 L’IA réfléchit…' : 'Votre tour (X)') : `Tour du joueur ${currentPlayer}`);
    }
    function render() {
        const cellSize = size === 3 ? 90 : size === 4 ? 70 : 56;
        boardEl.style.gridTemplateColumns = `repeat(${size}, ${cellSize}px)`;
        boardEl.style.gridTemplateRows = `repeat(${size}, ${cellSize}px)`;
        boardEl.style.gap = '8px';
        boardEl.replaceChildren();
        const line = gameover ? getWinningLine(board, 'X', size) || getWinningLine(board, 'O', size) : null;
        for (let i = 0; i < board.length; i++) {
            const cell = document.createElement('button');
            cell.type = 'button';
            cell.setAttribute('aria-label', board[i] ? `Case ${i + 1}, ${board[i]}` : `Case ${i + 1}, vide`);
            cell.disabled = Boolean(board[i] || gameover || thinking);
            const winning = Boolean(line?.includes(i));
            cell.style.cssText = `width:${cellSize}px;height:${cellSize}px;background:${winning ? 'rgba(16,185,129,.15)' : 'var(--surface-alt)'};border:2px solid ${winning ? 'var(--success)' : 'var(--border)'};border-radius:12px;display:flex;align-items:center;justify-content:center;font-size:${size === 3 ? '2.4rem' : size === 4 ? '1.8rem' : '1.4rem'};font-weight:900;cursor:${cell.disabled ? 'default' : 'pointer'};color:${board[i] === 'X' ? 'var(--primary)' : board[i] === 'O' ? 'var(--danger)' : 'var(--text)'};font-family:inherit`;
            cell.textContent = board[i] || '';
            if (!cell.disabled) cell.addEventListener('click', () => play(i));
            boardEl.appendChild(cell);
        }
    }
    function finish(winner) {
        gameover = true;
        thinking = false;
        if (aiTimer !== null) window.clearTimeout(aiTimer);
        aiTimer = null;
        if (winner === 'D') {
            scores.draws++;
            save('ttt_d', scores.draws);
            setStatus('🤝 Match nul !', 'var(--warning)');
        } else if (winner === 'X' && mode === 'ai') {
            scores.player++;
            save('ttt_w', scores.player);
            setStatus('🎉 Vous avez gagné !', 'var(--success)');
        } else if (winner === 'O' && mode === 'ai') {
            scores.ai++;
            save('ttt_a', scores.ai);
            setStatus('🤖 L’IA a gagné !', 'var(--danger)');
        } else {
            const key = winner === 'X' ? 'x' : 'o';
            scores[key]++;
            save(key === 'x' ? 'ttt_x_w' : 'ttt_o_w', scores[key]);
            setStatus(`🎉 Le joueur ${winner} a gagné !`, winner === 'X' ? 'var(--success)' : 'var(--danger)');
        }
        updateScore();
        render();
    }
    function play(index) {
        if (stopped || gameover || thinking || board[index]) return;
        board[index] = currentPlayer;
        if (checkWinner(board, currentPlayer, size)) return finish(currentPlayer);
        if (isBoardFull(board)) return finish('D');
        if (mode === 'duo') {
            currentPlayer = currentPlayer === 'X' ? 'O' : 'X';
            updateTurnStatus();
            render();
            return;
        }
        currentPlayer = 'O';
        thinking = true;
        updateTurnStatus();
        render();
        aiTimer = window.setTimeout(() => {
            aiTimer = null;
            if (stopped || gameover) return;
            const depth = size === 5 ? 3 : size === 4 ? 4 : 9;
            const move = getBestMove(board, 'O', 'X', size, depth);
            if (move !== -1 && !board[move]) board[move] = 'O';
            thinking = false;
            if (checkWinner(board, 'O', size)) return finish('O');
            if (isBoardFull(board)) return finish('D');
            currentPlayer = 'X';
            updateTurnStatus();
            render();
        }, 180);
    }
    function reset() {
        if (aiTimer !== null) window.clearTimeout(aiTimer);
        aiTimer = null;
        board = Array(size * size).fill(null);
        gameover = false;
        thinking = false;
        currentPlayer = 'X';
        updateTurnStatus();
        updateScore();
        render();
    }

    buttonAI.addEventListener('click', () => { mode = 'ai'; styleModeButtons(); reset(); });
    buttonDuo.addEventListener('click', () => { mode = 'duo'; styleModeButtons(); reset(); });
    container.querySelectorAll('.ttt-size-btn').forEach(button => button.addEventListener('click', () => {
        size = Number(button.dataset.size);
        styleModeButtons();
        reset();
    }));
    controlsContainer.querySelector('#tttRestart').addEventListener('click', reset);
    styleModeButtons();
    reset();
    return {
        stop() {
            stopped = true;
            if (aiTimer !== null) window.clearTimeout(aiTimer);
            aiTimer = null;
        }
    };
}
