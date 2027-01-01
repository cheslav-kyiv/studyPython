import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './styles.css';
import { CabinetPage } from './pages/CabinetPage.tsx';
import { SharePage } from './pages/SharePage.tsx';
import { StaffPage } from './pages/StaffPage.tsx';
import { VerifyPage } from './pages/VerifyPage.tsx';

const path = location.pathname.replace(/\/+$/, '') || '/';
const [Page, title] =
  path === '/cabinet' ? ([CabinetPage, 'Кабінет випускника ВАГ'] as const)
  : path === '/staff' ? ([StaffPage, 'Службова панель ВАГ'] as const)
  : path === '/s' ? ([SharePage, 'Перевірка за посиланням власника'] as const)
  : ([VerifyPage, 'Перевірка документа ВАГ'] as const);
document.title = title;

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <a className="skip" href="#main">До основного вмісту</a>
    <header className="top">
      <div className="wrap">
        <span className="brand">ГС «ВАГ»</span>
        <nav aria-label="Основна навігація">
          <a href="/" aria-current={path === '/' ? 'page' : undefined}>Перевірка</a>
          <a href="/cabinet" aria-current={path === '/cabinet' ? 'page' : undefined}>Кабінет випускника</a>
        </nav>
      </div>
    </header>
    <main id="main" className="wrap" tabIndex={-1}>
      <h1>{title}</h1>
      <Page />
    </main>
  </StrictMode>,
);
