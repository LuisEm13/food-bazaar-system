import { translate as t } from '../localization/language';
import { Component } from 'react';
import { AlertCircle } from 'lucide-react';
import { PageImportError } from '../utils/lazyPage';

export default class ErrorBoundary extends Component {
  state = { failure: null };

  static getDerivedStateFromError(error) {
    return { failure: { importFailed: error instanceof PageImportError } };
  }

  componentDidCatch(error, { componentStack }) {
    const kind = error instanceof PageImportError ? 'load' : 'render';
    const scope = this.props.page ? 'page' : 'app';
    console.error(`[KKC] ${scope} ${kind} failed`, {
      path: window.location.pathname,
      online: navigator.onLine,
      error: error instanceof PageImportError ? error.cause : error,
      componentStack,
    });
    // The fallback is usable even when the initial route failed under the splash.
    if (document.getElementById('startup-splash')) window.dispatchEvent(new Event('kkc:startup-ready'));
  }

  render() {
    const { failure } = this.state;
    if (!failure) return this.props.children;

    const { page } = this.props;
    const { importFailed } = failure;
    const title = !page ? 'KKC Food Bazaar could not open'
      : importFailed ? 'This page could not load' : 'Something went wrong on this page';
    const message = importFailed
      ? 'Reload the page to get the current version. If you’re offline, check your connection first.'
      : page ? 'Try opening this page again. You can also use the menu to go to another page.'
      : 'Reload the page to try opening the app again.';
    const fallback = <section className="panel access-panel" role="alert">
      <AlertCircle size={30} aria-hidden="true" />
      <h1>{t(title)}</h1>
      <p>{t(message)}</p>
      <div className="actions wrap">
        {page && !importFailed && <button type="button" className="button primary" onClick={() => this.setState({ failure: null })}>{t("Try again")}</button>}
        <button type="button" className={'button ' + (page && !importFailed ? 'secondary' : 'primary')} onClick={() => window.location.reload()}>{t("Reload page")}</button>
      </div>
    </section>;
    return page ? fallback : <main className="center-page">{fallback}</main>;
  }
}
