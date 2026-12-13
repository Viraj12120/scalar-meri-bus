import React from 'react';
import { createRoot } from 'react-dom/client';
import Rider from './rider.jsx';
import Crew from './crew.jsx';
import './styles.css';

function App() {
  const crewPage = new URLSearchParams(location.search).has('crew');
  return (
    <main>
      <header>
        <h1>Meri Bus</h1>
        <p>Find your bus by voice or text.</p>
      </header>
      {crewPage ? <Crew /> : <Rider />}
      <footer>
        <nav aria-label="Meri Bus pages">
          {crewPage ? <a href="/">Rider page</a> : <a href="/?crew">Crew access</a>}
        </nav>
      </footer>
    </main>
  );
}

createRoot(document.getElementById('root')).render(<App />);
