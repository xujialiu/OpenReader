Pod::Spec.new do |s|
  s.name = 'OpenReaderPdf'
  s.version = '1.0.0'
  s.summary = 'Original PDF pages, selection and narration ranges'
  s.description = s.summary
  s.license = 'MIT'
  s.author = ''
  s.homepage = 'https://docs.expo.dev/modules/'
  s.platforms = { :ios => '17.2' }
  s.swift_version = '5.9'
  s.source = { git: '' }
  s.static_framework = true
  s.frameworks = 'PDFKit', 'CryptoKit', 'WebKit'
  s.dependency 'ExpoModulesCore'
  s.resources = 'ZoteroSDT'
  s.source_files = '**/*.{h,m,mm,swift}'
end
