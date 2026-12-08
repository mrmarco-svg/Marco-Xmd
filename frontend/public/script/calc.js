export default function initCalc(container, controlsContainer) {
    container.innerHTML = `
        <div style="max-width:340px;margin:0 auto">
            <div style="background:var(--surface-alt);border:1px solid var(--border);border-radius:14px;padding:20px;text-align:right;margin-bottom:14px;overflow:hidden">
                <div id="calcExpr" aria-live="polite" style="font-family:'JetBrains Mono',monospace;font-size:.85rem;color:var(--text-muted);min-height:18px;word-break:break-all"></div>
                <div id="calcResult" role="status" aria-live="polite" style="font-family:'JetBrains Mono',monospace;font-size:2rem;font-weight:800;color:var(--primary);margin-top:4px;word-break:break-all">0</div>
            </div>
            <div id="calcPad" style="display:grid;grid-template-columns:repeat(4,1fr);gap:8px"></div>
        </div>
    `;
    controlsContainer.replaceChildren();

    const buttons = [
        { label: 'C', type: 'clear', color: 'var(--warning)' },
        { label: '⌫', type: 'back', color: 'var(--warning)' },
        { label: '%', type: 'percent', color: 'var(--primary)' },
        { label: '÷', type: 'op', color: 'var(--primary)' },
        { label: '7', type: 'num' }, { label: '8', type: 'num' }, { label: '9', type: 'num' },
        { label: '×', type: 'op', color: 'var(--primary)' },
        { label: '4', type: 'num' }, { label: '5', type: 'num' }, { label: '6', type: 'num' },
        { label: '-', type: 'op', color: 'var(--primary)' },
        { label: '1', type: 'num' }, { label: '2', type: 'num' }, { label: '3', type: 'num' },
        { label: '+', type: 'op', color: 'var(--primary)' },
        { label: '±', type: 'sign', color: 'var(--warning)' },
        { label: '0', type: 'num' }, { label: '.', type: 'dot' },
        { label: '=', type: 'eq', color: 'var(--success)', wide: true }
    ];
    let input = '0', accumulator = null, pendingOp = null;
    let replaceInput = true, expression = '', error = false;
    const exprEl = container.querySelector('#calcExpr');
    const resultEl = container.querySelector('#calcResult');
    const pad = container.querySelector('#calcPad');

    function format(value) {
        if (!Number.isFinite(value)) throw new Error('Résultat non fini');
        const rounded = Number(value.toPrecision(12));
        return Object.is(rounded, -0) ? '0' : String(rounded);
    }
    function apply(left, op, right) {
        let value;
        if (op === '+') value = left + right;
        else if (op === '-') value = left - right;
        else if (op === '×') value = left * right;
        else if (op === '÷') {
            if (right === 0) throw new Error('Division par zéro');
            value = left / right;
        } else throw new Error('Opération inconnue');
        return Number(format(value));
    }
    function update() {
        exprEl.textContent = expression;
        resultEl.textContent = error ? 'Erreur' : input;
    }
    function showError() {
        error = true;
        input = '0'; accumulator = null; pendingOp = null;
        expression = 'Erreur de calcul'; replaceInput = true;
        update();
    }
    function recover() {
        if (!error) return;
        input = '0'; accumulator = null; pendingOp = null;
        expression = ''; replaceInput = true; error = false;
    }
    function clear() {
        input = '0'; accumulator = null; pendingOp = null;
        expression = ''; replaceInput = true; error = false;
        update();
    }
    function digit(value) {
        recover();
        if (replaceInput) { input = value; replaceInput = false; }
        else if (input.length < 16) input = input === '0' ? value : input + value;
        update();
    }
    function decimal() {
        recover();
        if (replaceInput) { input = '0.'; replaceInput = false; }
        else if (!input.includes('.')) input += '.';
        update();
    }
    function operator(op) {
        recover();
        const value = Number(input);
        if (!Number.isFinite(value)) return showError();
        if (pendingOp && !replaceInput) {
            try { accumulator = apply(accumulator, pendingOp, value); }
            catch { return showError(); }
            input = format(accumulator);
        } else if (accumulator === null || !pendingOp) accumulator = value;
        pendingOp = op;
        expression = `${format(accumulator)} ${op}`;
        replaceInput = true;
        update();
    }
    function equals() {
        recover();
        if (!pendingOp || accumulator === null || replaceInput) return;
        const fullExpression = `${format(accumulator)} ${pendingOp} ${input} =`;
        try {
            input = format(apply(accumulator, pendingOp, Number(input)));
            expression = fullExpression;
            accumulator = null; pendingOp = null; replaceInput = true;
            update();
        } catch { showError(); }
    }
    function percent() {
        recover();
        const value = Number(input);
        const converted = pendingOp === '+' || pendingOp === '-'
            ? (accumulator * value) / 100
            : value / 100;
        try { input = format(converted); replaceInput = false; update(); }
        catch { showError(); }
    }
    function backspace() {
        recover();
        if (replaceInput && pendingOp) {
            pendingOp = null; accumulator = null; expression = '';
            input = '0'; replaceInput = false;
        } else {
            replaceInput = false;
            input = input.length <= 1 || (input.length === 2 && input.startsWith('-')) ? '0' : input.slice(0, -1);
        }
        update();
    }
    function sign() {
        recover();
        if (input !== '0') input = input.startsWith('-') ? input.slice(1) : `-${input}`;
        replaceInput = false;
        update();
    }
    function handle(button) {
        if (button.type === 'num') digit(button.label);
        else if (button.type === 'dot') decimal();
        else if (button.type === 'op') operator(button.label);
        else if (button.type === 'eq') equals();
        else if (button.type === 'percent') percent();
        else if (button.type === 'back') backspace();
        else if (button.type === 'sign') sign();
        else if (button.type === 'clear') clear();
    }

    buttons.forEach(button => {
        const element = document.createElement('button');
        element.type = 'button';
        element.textContent = button.label;
        element.setAttribute('aria-label', button.label === '⌫' ? 'Effacer le dernier chiffre' : button.label);
        const numeric = button.type === 'num' || button.type === 'dot';
        element.style.cssText = `padding:20px;border-radius:14px;border:none;font-size:1.3rem;font-weight:700;cursor:pointer;font-family:'JetBrains Mono',monospace;touch-action:manipulation;background:${button.type === 'eq' ? 'linear-gradient(135deg,var(--success),#059669)' : button.color || (numeric ? 'var(--surface-alt)' : 'var(--primary)')};color:${button.type === 'eq' || !numeric ? '#fff' : 'var(--text)'};box-shadow:0 3px 8px rgba(0,0,0,.1);transition:transform .1s;${button.wide ? 'grid-column:span 2;' : ''}`;
        element.addEventListener('pointerdown', () => { element.style.transform = 'scale(.96)'; });
        element.addEventListener('pointerup', () => { element.style.transform = 'scale(1)'; });
        element.addEventListener('pointercancel', () => { element.style.transform = 'scale(1)'; });
        // A single click handler serves mouse, keyboard activation and touch-generated clicks.
        element.addEventListener('click', () => handle(button));
        pad.appendChild(element);
    });
    function onKey(event) {
        if (!container.isConnected || container.closest('.modal')?.classList.contains('active') === false) return;
        const key = event.key;
        let handled = true;
        if (/^[0-9]$/.test(key)) digit(key);
        else if (key === '.' || key === ',') decimal();
        else if (['+', '-', '*', '/'].includes(key)) operator(({ '*': '×', '/': '÷' })[key] || key);
        else if (key === 'Enter' || key === '=') equals();
        else if (key === 'Backspace') backspace();
        else if (key === 'Escape' || key === 'Delete') clear();
        else handled = false;
        if (handled) event.preventDefault();
    }
    document.addEventListener('keydown', onKey);
    update();
    return { stop() { document.removeEventListener('keydown', onKey); } };
}
