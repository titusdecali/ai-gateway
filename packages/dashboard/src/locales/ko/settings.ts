// Korean for the Settings page. Most of its strings are historically kept in setup.ts (the facts
// panel reuses that wording), but a string this round changed gets its Korean here instead, so this
// file never collides with setup.ts, which another editor may be changing at the same time.
export default {
  'From {min} to {max} days. A month\'s spending limit and the unusual-usage check need {min} days of calls.': '{min}일에서 {max}일까지 설정할 수 있습니다. 월 지출 한도와 비정상 사용 점검에는 {min}일치 호출이 필요합니다.',
  "Read from the server's environment when it starts. Change them there. Keys and passwords never show here.": '서버가 시작될 때 서버 환경에서 읽은 값입니다. 변경은 서버에서 하세요. 키와 비밀번호는 여기에 표시되지 않습니다.',
  'The From address above is not set, so alerts are recorded without email and sign-in codes are printed in the server log.': '위의 발신 주소가 설정되지 않아 알림은 이메일 없이 기록되고 로그인 코드는 서버 로그에 출력됩니다.',
  'No sender is set up. Ask whoever set up your hosting to add an email sender, such as Resend or Postmark, to the gateway, so alert emails can go out.': '발신 서비스가 설정되지 않았습니다. 알림 이메일이 나갈 수 있도록 호스팅을 설정한 담당자에게 Resend, Postmark 같은 이메일 발신 서비스를 게이트웨이에 추가해 달라고 요청하세요.',
  'Without a Public URL set above, alert emails carry no link to the dashboard and single sign-on is off.': '위의 공개 URL이 설정되지 않으면 알림 이메일에 대시보드 링크가 들어가지 않고 싱글 사인온이 꺼집니다.',
  'The "Generate report" button on the Overview page, and the questions under it. Each answer is a call the gateway pays for, logged under {namespace}. It sends the page\'s numbers and names (apps, people, agents, models) to the model\'s provider. It never sends prompt or answer text.': '개요 페이지의 "리포트 생성" 버튼과 그 아래 질문입니다. 각 답변은 게이트웨이가 비용을 부담하는 호출이며 {namespace} 아래에 기록됩니다. 페이지의 숫자와 이름(앱, 사용자, 에이전트, 모델)을 모델의 제공업체로 보내며, 프롬프트나 답변 텍스트는 보내지 않습니다.',
  'Automatic (fast and smart models)': '자동 (빠르고 성능 좋은 모델)',
  'fast and smart models': '빠르고 성능 좋은 모델',
} satisfies Record<string, string>
