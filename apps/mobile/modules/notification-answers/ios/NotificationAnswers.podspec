Pod::Spec.new do |s|
  s.name           = 'NotificationAnswers'
  s.version        = '1.0.0'
  s.summary        = 'Sends what a person answers on a notification of Yana'
  s.homepage       = 'https://github.com/mrahmadt/yana'
  s.license        = 'See the repository'
  s.author         = 'Yana'
  s.source         = { :path => '.' }
  s.platforms      = { :ios => '16.4' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.dependency 'ExpoNotifications'
  s.source_files   = '*.swift'
end
