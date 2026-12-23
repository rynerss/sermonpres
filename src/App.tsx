import { Route, Routes } from 'react-router-dom';
import HistoryView from './features/history/HistoryView';
import PresenterView from './features/presenter/PresenterView';
import SettingsView from './features/settings/SettingsView';
import ListenView from './features/speech/ListenView';

export default function App() {
  return (
    <Routes>
      <Route path="/" element={<ListenView />} />
      <Route path="/present" element={<PresenterView />} />
      <Route path="/history" element={<HistoryView />} />
      <Route path="/settings" element={<SettingsView />} />
    </Routes>
  );
}
