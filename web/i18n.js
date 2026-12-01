// Screen text in three languages. {name} style placeholders are filled by tr().
window.I18N = {
  ko: {
    settings: '설정', reload: '다시 읽기', projects: '프로젝트 등록', close: '닫기', loading: '읽는 중…',
    theme: '화면 테마', language: '언어',
    themeHelp: '화면의 색과 모양을 견본에서 고릅니다. 고르면 바로 바뀌고 이 브라우저에만 저장됩니다. 좌우로 나뉜 견본은 OS의 라이트 / 다크 설정에 맞춥니다.',
    langHelp: '화면에 쓰는 언어입니다. 이 브라우저에만 저장됩니다.',
    tSystem: '시스템 설정', tLight: '라이트', tDark: '다크', tGreen: '그린', tPixel: '픽셀',
    account: '계정', signedInAs: '{name}(으)로 로그인했습니다. 이 PC에만 저장된 계정입니다.', signOut: '로그아웃',
    resetHelp: '비밀번호를 잊었다면 이 PC에서 아래 명령을 실행하세요. 계정만 지워지고 데이터는 그대로이며, 다시 열면 계정을 새로 만들 수 있습니다.',
    errGeneric: '처리하지 못했습니다: {message}',
  },
  ja: {
    settings: '設定', reload: '再読み込み', projects: 'プロジェクトを登録', close: '閉じる', loading: '読み込み中…',
    theme: '画面テーマ', language: '言語',
    themeHelp: '画面の色と形を見本から選びます。選ぶとすぐに変わり、このブラウザにだけ保存されます。左右に分かれた見本は OS のライト / ダークに従います。',
    langHelp: '画面の言語です。このブラウザにだけ保存されます。',
    tSystem: 'システム設定', tLight: 'ライト', tDark: 'ダーク', tGreen: 'グリーン', tPixel: 'ピクセル',
    account: 'アカウント', signedInAs: '{name} でサインインしています。この PC にだけ保存されたアカウントです。', signOut: 'サインアウト',
    resetHelp: 'パスワードを忘れたときは、この PC で次のコマンドを実行してください。アカウントだけが消え、データはそのままです。開き直すとアカウントを作り直せます。',
    errGeneric: '処理できませんでした: {message}',
  },
  en: {
    settings: 'Settings', reload: 'Read again', projects: 'Add projects', close: 'Close', loading: 'Reading…',
    theme: 'Theme', language: 'Language',
    themeHelp: 'Pick the colors and shapes from the samples. It changes right away and is saved in this browser only. The split sample follows the OS light / dark setting.',
    langHelp: 'The language of the screen. Saved in this browser only.',
    tSystem: 'System', tLight: 'Light', tDark: 'Dark', tGreen: 'Green', tPixel: 'Pixel',
    account: 'Account', signedInAs: 'Signed in as {name}. The account is kept on this PC only.', signOut: 'Sign out',
    resetHelp: 'Forgot the password? Run this command on this PC. Only the account is removed, your data stays, and you can create the account again.',
    errGeneric: "Couldn't do that: {message}",
  },
};
