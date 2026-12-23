import { NavLink } from 'react-router-dom';
import { openPresenterWindow } from '../lib/presenterWindow';

export default function TopBar() {
  return (
    <header className="topbar">
      <div className="brand">
        <span className="brand-mark" aria-hidden="true">SP</span>
        <div className="brand-text">
          <strong>SermonPres</strong>
          <small>Live Scripture detection</small>
        </div>
      </div>
      <nav className="topnav" aria-label="Main">
        <NavLink to="/" end className={({ isActive }) => (isActive ? 'nav-link active' : 'nav-link')}>
          Listen
        </NavLink>
        <NavLink to="/history" className={({ isActive }) => (isActive ? 'nav-link active' : 'nav-link')}>
          History
        </NavLink>
        <NavLink to="/settings" className={({ isActive }) => (isActive ? 'nav-link active' : 'nav-link')}>
          Settings
        </NavLink>
        <button type="button" className="btn btn-outline btn-small" onClick={openPresenterWindow}>
          Open Presenter ↗
        </button>
      </nav>
    </header>
  );
}
