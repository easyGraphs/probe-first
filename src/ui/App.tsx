import { dismissNotice, useStore } from '../store';
import { Canvas } from './Canvas';
import { Inspector } from './Inspector';
import { Palette } from './Palette';
import { Scope } from './Scope';
import { Toolbar } from './Toolbar';

export function App() {
  const notice = useStore((s) => s.notice);
  return (
    <div className="app">
      <Toolbar />
      <div className="workspace">
        <Palette />
        <main className="stage">
          {notice && (
            <div className="notice">
              <pre>{notice}</pre>
              <button onClick={dismissNotice}>Dismiss</button>
            </div>
          )}
          <Canvas />
          <Scope />
        </main>
        <Inspector />
      </div>
    </div>
  );
}
