import { CheckIcon, ChevronDownIcon } from './Icons';
import { noteCovers, noteCoverImage, notePapers, validNoteCover, validNotePaper,
  type NoteCover, type NotePaper } from '../lib/noteStationery';
import './note-stationery.css';

const papers = { plain: '素纸', honey: '暖杏', rose: '浅桃', sage: '青叶', sky: '晴蓝' };
const covers = { lake: '湖畔', forest: '森林', night: '星夜' };
type Style = { paper?: NotePaper; cover?: NoteCover };

export function NoteStationery({ paper, cover, disabled, onChange }: Style & {
  disabled: boolean; onChange: (style: Style) => void;
}) {
  const selectedPaper = validNotePaper(paper) ? paper : undefined;
  const selectedCover = validNoteCover(cover) ? cover : undefined;
  const paperOptions = [undefined, ...notePapers];
  const coverOptions = [undefined, ...noteCovers];
  return <div className="note-stationery">
    {selectedCover && <div className="note-cover-preview" aria-hidden="true"
      style={{ backgroundImage: noteCoverImage(selectedCover) }} />}
    <details>
      <summary>纸张与封面
        <small>{selectedPaper ? papers[selectedPaper] : '主题色'} · {selectedCover ? covers[selectedCover] : '无封面'}</small>
        <ChevronDownIcon aria-hidden="true" />
      </summary>
      <div className="note-paper-choices" role="group" aria-label="选择纸色">
        {paperOptions.map(value => <button key={value ?? 'theme'} type="button" disabled={disabled}
          data-paper={value ?? 'theme'} aria-pressed={selectedPaper === value} onClick={() => onChange({ paper: value })}>
          <span aria-hidden="true">{selectedPaper === value && <CheckIcon />}</span>
          {value ? papers[value] : '主题'}
        </button>)}
      </div>
      <div className="note-cover-choices" role="group" aria-label="选择封面">
        {coverOptions.map(value => <button key={value ?? 'none'} type="button" disabled={disabled}
          aria-pressed={selectedCover === value} onClick={() => onChange({ cover: value })}>
          <span aria-hidden="true" style={{ backgroundImage: noteCoverImage(value) }}>
            {selectedCover === value && <CheckIcon />}
          </span>
          {value ? covers[value] : '无封面'}
        </button>)}
      </div>
    </details>
  </div>;
}
