import type { AssistantPage } from './AssistantSwitcher';
import './assistant-visuals.css';

/** The paper boat and its reflection echo the dock in the app name. */
export function AssistantIllustration({ assistant, search }: { assistant: AssistantPage; search?: boolean }) {
  return <svg aria-hidden="true" className="assistant-illustration" data-assistant={assistant} viewBox="0 0 168 100" fill="none">
    <path fill="currentColor" opacity=".075" d="M22 75A62 62 0 0 1 146 75z"/>
    <circle cx="111" cy="31" r="12" fill="var(--art-sun)"/>
    <path fill="currentColor" opacity=".16" d="M14 70L51 39l23 15 15-8 13 9 21-12 31 27z"/>
    <path fill="currentColor" opacity=".2" d="M12 70l19-15 27 7 19-6 34 6 18-9 28 17z"/>
    <g stroke="currentColor" strokeWidth="2" strokeLinecap="round">
      <path d="M7 71h154M25 77h20m6 6h40m18-5h25M77 90h26" opacity=".36"/>
      <path d="M44 25q4-1 7 3 1-5 5-6m16-4q3-1 5 2 1-3 4-4" strokeWidth="1.5" opacity=".78"/>
    </g>
    {search ? <g stroke="currentColor" strokeWidth="5" strokeLinecap="round">
      <circle cx="81" cy="47" r="18" fill="var(--surface)" /><path d="M94 60l13 13" />
      <path d="M71 46q1-7 8-8" strokeWidth="2.5" opacity=".4"/>
    </g> : <g>
      <path d="M51 54l29-22 31 22-14 15H68z" fill="#fcfbff" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round"/>
      <path d="M80 32v28l31-6z" fill="currentColor" opacity=".23"/>
      <path d="M51 54l17 15h29l14-15-31 6z" fill="currentColor"/>
      <path d="M51 54l17 15h29z" fill="white" opacity=".23"/>
    </g>}
  </svg>;
}
